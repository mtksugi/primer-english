export const PLAY_COUNT_THRESHOLD_RATIO = 0.8;
export const PARTIAL_FLUSH_SECONDS = 30;
export const CYCLE_RESET_START_RATIO = 0.2;
export const CYCLE_RESET_REWIND_RATIO = 0.5;
export const PLAY_PROGRESS_STORAGE_KEY = 'primer-play-progress';
export const PLAY_QUEUE_STORAGE_KEY = 'primer-play-queue';

const MAX_STORED_EPISODES = 100;
const MAX_QUEUED_EVENTS = 100;
const STORAGE_SYNC_STEP_SECONDS = 10;
const WALL_CLOCK_GRACE_SECONDS = 1.5;

function readJson(storage, key, fallback) {
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function readProgressMap(storage) {
  const parsed = readJson(storage, PLAY_PROGRESS_STORAGE_KEY, {});
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

function writeProgressMap(storage, map) {
  if (!storage) return;
  try {
    const entries = Object.entries(map).filter(
      ([, v]) => v && Number.isFinite(v.sec) && v.sec > 0,
    );
    if (entries.length === 0) {
      storage.removeItem(PLAY_PROGRESS_STORAGE_KEY);
      return;
    }
    entries.sort((a, b) => Number(b[1].updatedAt || 0) - Number(a[1].updatedAt || 0));
    const trimmed = Object.fromEntries(entries.slice(0, MAX_STORED_EPISODES));
    storage.setItem(PLAY_PROGRESS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    /* Ignore storage quota or private mode restrictions. */
  }
}

function loadStoredSeconds(storage, episodeId) {
  if (!episodeId) return 0;
  const sec = Number(readProgressMap(storage)[episodeId]?.sec);
  return Number.isFinite(sec) && sec > 0 ? sec : 0;
}

function saveStoredSeconds(storage, episodeId, sec, now) {
  if (!storage || !episodeId) return;
  const map = readProgressMap(storage);
  if (Number.isFinite(sec) && sec > 0) {
    map[episodeId] = { sec: Math.round(sec * 10) / 10, updatedAt: now };
  } else {
    delete map[episodeId];
  }
  writeProgressMap(storage, map);
}

export function createPlayQueue({ storage = null } = {}) {
  let nextSeq = 0;
  // Fallback memory list used ONLY when storage is absent or throws on write.
  let unsavedItems = [];

  function loadFromStorage() {
    if (!storage) return null;
    try {
      const raw = storage.getItem(PLAY_QUEUE_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item) =>
          item &&
          typeof item === 'object' &&
          typeof item.id === 'string' &&
          typeof item.episodeId === 'string' &&
          typeof item.completed === 'boolean' &&
          Number.isFinite(item.listenedSec) &&
          item.listenedSec >= 0,
      );
    } catch {
      return null;
    }
  }

  function saveToStorage(items) {
    if (!storage) return false;
    try {
      if (items.length === 0) {
        storage.removeItem(PLAY_QUEUE_STORAGE_KEY);
      } else {
        storage.setItem(
          PLAY_QUEUE_STORAGE_KEY,
          JSON.stringify(items.slice(-MAX_QUEUED_EVENTS)),
        );
      }
      return true;
    } catch {
      return false;
    }
  }

  return {
    enqueue({
      episodeId,
      listenedSec,
      completed,
      totalSessionSec = 0,
      now = Date.now(),
    }) {
      if (!episodeId) return null;
      const entry = {
        id: `${now}-${++nextSeq}-${Math.random().toString(36).slice(2, 8)}`,
        episodeId,
        listenedSec: Math.max(0, Math.round(Number(listenedSec || 0))),
        completed: Boolean(completed),
        totalSessionSec: Math.max(0, Math.round(Number(totalSessionSec || 0))),
        createdAt: now,
      };
      const stored = loadFromStorage();
      if (stored !== null) {
        const merged = [...stored, ...unsavedItems, entry].slice(-MAX_QUEUED_EVENTS);
        if (saveToStorage(merged)) {
          unsavedItems = [];
          return entry;
        }
      }
      unsavedItems = [...unsavedItems, entry].slice(-MAX_QUEUED_EVENTS);
      return entry;
    },

    remove(id) {
      unsavedItems = unsavedItems.filter((item) => item.id !== id);
      const stored = loadFromStorage();
      if (stored !== null) {
        const next = stored.filter((item) => item.id !== id);
        if (next.length !== stored.length) saveToStorage(next);
      }
    },

    list() {
      const stored = loadFromStorage();
      if (stored === null) return unsavedItems.slice();
      if (unsavedItems.length === 0) return stored;
      const seen = new Set(stored.map((item) => item.id));
      return [...stored, ...unsavedItems.filter((item) => !seen.has(item.id))].slice(
        -MAX_QUEUED_EVENTS,
      );
    },
  };
}

export function createPlayTracker({ storage = null } = {}) {
  let episodeId = null;
  let runStart = null;
  let runStartNow = null;
  let lastPos = 0;
  let maxPosInCycle = 0;
  let listened = 0;
  let sessionListened = 0;
  let unsentListened = 0;
  let countedInCycle = false;
  let persistedListened = 0;

  const clampPos = (pos) => (Number.isFinite(pos) ? Math.max(0, pos) : 0);
  const recordPeak = (pos) => {
    if (pos > maxPosInCycle) maxPosInCycle = pos;
  };
  const resetCycle = (nextPos = 0) => {
    countedInCycle = false;
    listened = 0;
    sessionListened = 0;
    maxPosInCycle = nextPos;
  };
  const thresholdFor = (duration) =>
    Number.isFinite(duration) && duration > 0
      ? duration * PLAY_COUNT_THRESHOLD_RATIO
      : 0;

  function advance(pos, { keepRunning = false, now = Date.now(), playbackRate = 1 } = {}) {
    if (runStart === null) return;
    const safePos = Number.isFinite(pos) ? Math.max(0, pos) : null;
    let delta = safePos !== null ? Math.max(0, safePos - runStart) : 0;
    // Reject physically impossible forward jumps (e.g. WebKit reporting a stale
    // pre-seek currentTime right after seeking back to 0).
    if (delta > 0 && runStartNow !== null && Number.isFinite(now)) {
      const elapsedSec = Math.max(0, (now - runStartNow) / 1000);
      const rate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
      if (delta > elapsedSec * Math.max(1, rate) + WALL_CLOCK_GRACE_SECONDS) {
        delta = 0;
      }
    }
    if (!countedInCycle) listened += delta;
    if (safePos !== null && delta > 0) recordPeak(safePos);
    sessionListened += delta;
    unsentListened += delta;
    if (keepRunning && safePos !== null) {
      runStart = safePos;
      runStartNow = now;
    } else {
      runStart = null;
      runStartNow = null;
    }
  }

  function syncStorage(now, { force = false } = {}) {
    if (!episodeId) return;
    if (listened <= 0) {
      if (persistedListened > 0 || force) {
        saveStoredSeconds(storage, episodeId, 0, now);
        persistedListened = 0;
      }
      return;
    }
    if (force || Math.abs(listened - persistedListened) >= STORAGE_SYNC_STEP_SECONDS) {
      saveStoredSeconds(storage, episodeId, listened, now);
      persistedListened = listened;
    }
  }

  function maybeComplete(duration, now, { isEnded = false, keepalive = false } = {}) {
    if (!episodeId || countedInCycle) return null;
    const threshold = thresholdFor(duration);
    const reached =
      threshold > 0 ? listened >= threshold : isEnded && listened > 0;
    if (!reached) return null;

    const unsent = Math.round(unsentListened);
    const totalSessionSec = Math.round(Math.max(sessionListened, unsent));
    countedInCycle = !isEnded;
    if (isEnded) maxPosInCycle = 0;
    listened = 0;
    sessionListened = 0;
    unsentListened = 0;
    syncStorage(now, { force: true });
    return {
      type: 'complete',
      episodeId,
      listenedSec: unsent,
      totalSessionSec,
      keepalive,
    };
  }

  function maybePartial({ keepalive = false } = {}) {
    if (!episodeId || unsentListened < PARTIAL_FLUSH_SECONDS) return null;
    const sec = Math.round(unsentListened);
    unsentListened = 0;
    return {
      type: 'partial',
      episodeId,
      listenedSec: sec,
      keepalive,
    };
  }

  // Single settlement pipeline shared by all lifecycle hooks.
  function settle(
    duration,
    now,
    { keepalive = false, allowPartial = false, forceSync = true, isEnded = false } = {},
  ) {
    const completed = maybeComplete(duration, now, { isEnded, keepalive });
    if (completed) return completed;
    syncStorage(now, { force: forceSync });
    return allowPartial ? maybePartial({ keepalive }) : null;
  }

  return {
    switchEpisode(
      nextEpisodeId,
      { currentPos = lastPos, duration = 0, playbackRate = 1, now = Date.now() } = {},
    ) {
      // Same episode source reload (e.g. R2 cache swap or error reload):
      // flush progress and reset a completed cycle since playback restarts at 0:00,
      // while preserving unfinished listened seconds.
      if (episodeId && episodeId === nextEpisodeId) {
        advance(currentPos, { now, playbackRate });
        const completed = maybeComplete(duration, now);
        if (countedInCycle) resetCycle(0);
        else maxPosInCycle = 0;
        lastPos = 0;
        if (completed) return completed;
        syncStorage(now, { force: true });
        return maybePartial();
      }
      let action = null;
      if (episodeId && episodeId !== nextEpisodeId) {
        advance(currentPos, { now, playbackRate });
        action = settle(duration, now, { allowPartial: true });
      }
      episodeId = nextEpisodeId || null;
      runStart = null;
      runStartNow = null;
      lastPos = 0;
      resetCycle(0);
      listened = loadStoredSeconds(storage, episodeId);
      persistedListened = listened;
      unsentListened = 0;
      return action;
    },

    onPlay(pos, { seeking = false, now = Date.now() } = {}) {
      if (seeking) return;
      const safePos = clampPos(pos);
      runStart = safePos;
      runStartNow = now;
      lastPos = safePos;
      recordPeak(safePos);
    },

    onTimeUpdate(
      pos,
      duration,
      {
        paused = false,
        seeking = false,
        hidden = false,
        playbackRate = 1,
        now = Date.now(),
      } = {},
    ) {
      if (!episodeId || paused || seeking || !Number.isFinite(pos)) return null;
      const safePos = clampPos(pos);
      if (runStart === null) {
        runStart = safePos;
        runStartNow = now;
        lastPos = safePos;
        recordPeak(safePos);
        return null;
      }
      advance(safePos, { keepRunning: true, now, playbackRate });
      lastPos = safePos;
      return settle(duration, now, { keepalive: hidden, forceSync: false });
    },

    onBeforeSeek(
      pos,
      duration,
      { paused = false, hidden = false, playbackRate = 1, now = Date.now() } = {},
    ) {
      if (!episodeId || paused || !Number.isFinite(pos)) return null;
      const safePos = clampPos(pos);
      advance(safePos, { now, playbackRate });
      lastPos = safePos;
      return settle(duration, now, { keepalive: hidden });
    },

    onSeeking(duration, { hidden = false, playbackRate = 1, now = Date.now() } = {}) {
      if (!episodeId) return null;
      advance(lastPos, { now, playbackRate });
      return settle(duration, now, { keepalive: hidden });
    },

    onSeeked(nextPos, duration, { paused = false, now = Date.now() } = {}) {
      if (!episodeId || !Number.isFinite(nextPos)) return;
      const safeNext = clampPos(nextPos);
      const peakPos = Math.max(maxPosInCycle, lastPos);
      if (countedInCycle) {
        const hasDuration = Number.isFinite(duration) && duration > 0;
        const backNearStart = hasDuration
          ? safeNext < duration * CYCLE_RESET_START_RATIO
          : safeNext <= 0;
        const rewoundFar =
          hasDuration && peakPos - safeNext >= duration * CYCLE_RESET_REWIND_RATIO;
        if (backNearStart || rewoundFar) resetCycle(safeNext);
      } else {
        recordPeak(safeNext);
      }
      lastPos = safeNext;
      if (!paused) {
        runStart = safeNext;
        runStartNow = now;
      }
    },

    onPause(
      pos,
      duration,
      { ended = false, hidden = false, playbackRate = 1, now = Date.now() } = {},
    ) {
      if (!episodeId) return null;
      const safePos = Number.isFinite(pos) ? clampPos(pos) : lastPos;
      advance(safePos, { now, playbackRate });
      lastPos = safePos;
      return settle(duration, now, {
        keepalive: hidden,
        allowPartial: !ended,
        forceSync: !ended,
      });
    },

    onError(pos, duration, { hidden = false, playbackRate = 1, now = Date.now() } = {}) {
      if (!episodeId) return null;
      const safePos = Number.isFinite(pos) && pos > 0 ? clampPos(pos) : lastPos;
      advance(safePos, { now, playbackRate });
      lastPos = safePos;
      return settle(duration, now, { keepalive: hidden, allowPartial: true });
    },

    onHide(
      pos,
      duration,
      { paused = false, seeking = false, playbackRate = 1, now = Date.now() } = {},
    ) {
      if (!episodeId) return null;
      if (!paused && !seeking && Number.isFinite(pos)) {
        const safePos = clampPos(pos);
        advance(safePos, { keepRunning: true, now, playbackRate });
        lastPos = safePos;
      }
      return settle(duration, now, { keepalive: true, allowPartial: true });
    },

    onEnded(pos, duration, { hidden = false, playbackRate = 1, now = Date.now() } = {}) {
      if (!episodeId) return null;
      const safePos = Number.isFinite(pos) && pos > 0 ? clampPos(pos) : 0;
      const endPos =
        safePos > 0
          ? safePos
          : Number.isFinite(duration) && duration > 0
            ? duration
            : lastPos;
      const effectiveDuration =
        Number.isFinite(duration) && duration > 0 ? duration : safePos;
      advance(endPos, { now, playbackRate });
      lastPos = 0;
      const completed = maybeComplete(effectiveDuration, now, {
        isEnded: true,
        keepalive: hidden,
      });
      if (completed) return completed;
      if (countedInCycle) resetCycle(0);
      else maxPosInCycle = 0;
      syncStorage(now, { force: true });
      return maybePartial({ keepalive: hidden });
    },

    getState() {
      return {
        episodeId,
        runStart,
        lastPos,
        maxPosInCycle,
        listened,
        sessionListened,
        unsentListened,
        countedInCycle,
      };
    },
  };
}
