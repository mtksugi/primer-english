import { app, esc, heading, back, clock, icon, iconButton, request } from './view.js';
import { formatDelta, refreshProgress } from './progress.js';
import { createPlayQueue, createPlayTracker } from './play-tracker.js';

const media = document.querySelector('#media');
let active = null;
let dispose = () => {};
let playError = '';
let listenFeedback = '';
let pendingPlay = Promise.resolve();
let speed = Number(localStorage.getItem('primer-speed') || 1);
const skipSeconds = 10;
const speeds = [0.7, 0.8, 0.9, 1, 1.2];
if (!speeds.includes(speed)) speed = 1;
const tracker = createPlayTracker({ storage: localStorage });
const playQueue = createPlayQueue({ storage: localStorage });
const inFlightQueueIds = new Set();
let retryQueueRequested = false;

export function leavePlayer() {
  dispose();
  dispose = () => {};
}
function isHidden() {
  return document.visibilityState === 'hidden';
}
function trackPending(promise) {
  const settled = promise.catch(() => {});
  pendingPlay = pendingPlay.then(() => settled, () => settled);
  return settled;
}
function sendQueuedEntry(entry, { keepalive = false, fallbackDuration = 0 } = {}) {
  if (!entry || inFlightQueueIds.has(entry.id)) return Promise.resolve();
  inFlightQueueIds.add(entry.id);
  const payload = {
    completed: entry.completed,
    listened_sec: entry.listenedSec,
    event_id: entry.id,
  };
  const useKeepalive = keepalive || isHidden();
  // Start fetch synchronously so pagehide/background keepalive requests are never delayed by prior promises.
  const reqPromise = request(
    'episodes/' + encodeURIComponent(entry.episodeId) + '/played',
    payload,
    useKeepalive ? { keepalive: true } : {},
  );
  const done = reqPromise
    .then(async (res) => {
      playQueue.remove(entry.id);
      const isActive = active?.id === entry.episodeId;
      if (typeof res?.play_count === 'number' && isActive) {
        active.play_count = Math.max(Number(active.play_count || 0), res.play_count);
      }
      const setFeedback = (summary) => {
        if (!entry.completed || active?.id !== entry.episodeId) return;
        const added = formatDelta(
          entry.totalSessionSec || entry.listenedSec || fallbackDuration || 0,
        );
        const todayPart = summary
          ? '（今日 ' + formatDelta(summary.today_seconds) + '）'
          : '';
        listenFeedback = 'お疲れさま！ +' + added + todayPart;
      };
      setFeedback(null);
      media.dispatchEvent(new Event('playbackfeedback'));
      if (!useKeepalive) {
        const summary = await refreshProgress();
        if (summary) {
          setFeedback(summary);
          media.dispatchEvent(new Event('playbackfeedback'));
        }
      }
    })
    .catch(() => {
      /* Keep entry in playQueue so online/visible/next-play retry delivers it. */
    })
    .finally(() => {
      inFlightQueueIds.delete(entry.id);
      if (retryQueueRequested && inFlightQueueIds.size === 0) {
        retryQueueRequested = false;
        flushPlayQueue();
      }
    });
  return trackPending(done);
}
function flushPlayQueue({ keepalive = false, fallbackDurations = null } = {}) {
  for (const item of playQueue.list()) {
    if (inFlightQueueIds.has(item.id)) {
      retryQueueRequested = true;
      continue;
    }
    const fallbackDuration =
      fallbackDurations?.get(item.episodeId) ||
      (active?.id === item.episodeId ? active?.duration || 0 : 0);
    void sendQueuedEntry(item, { keepalive, fallbackDuration });
  }
}
function currentDuration(target = active) {
  return Number.isFinite(media.duration) && media.duration > 0
    ? media.duration
    : Number(target?.duration || 0);
}
function dispatchTracking(action, target = active) {
  if (!action || !target) return;
  const keepalive = Boolean(action.keepalive) || isHidden();
  playQueue.enqueue({
    episodeId: target.id,
    listenedSec:
      Number.isFinite(action.listenedSec) && action.listenedSec >= 0
        ? action.listenedSec
        : 0,
    completed: action.type === 'complete',
    totalSessionSec: action.type === 'complete' ? action.totalSessionSec || 0 : 0,
  });
  flushPlayQueue({
    keepalive,
    fallbackDurations: new Map([[target.id, target.duration || 0]]),
  });
}
function load(e) {
  void flushPlayQueue();
  if (
    active?.id === e.id &&
    (active.audio_url === e.audio_url ||
      (!media.error && (!media.paused || media.currentTime > 0)))
  ) {
    if (typeof e.play_count === 'number') {
      active.play_count = Math.max(Number(active.play_count || 0), e.play_count);
    }
    return;
  }
  const previous = active;
  const switchAction = tracker.switchEpisode(e.id, {
    currentPos: media.currentTime,
    duration: currentDuration(previous),
    playbackRate: media.playbackRate,
  });
  if (switchAction && previous) dispatchTracking(switchAction, previous);
  const preservedPlayCount =
    previous?.id === e.id
      ? Math.max(Number(previous.play_count || 0), Number(e.play_count || 0))
      : Number(e.play_count || 0);
  active = { ...e, play_count: preservedPlayCount };
  media.src = e.audio_url;
  media.defaultPlaybackRate = speed;
  media.playbackRate = speed;
  playError = '';
  listenFeedback = '';
  if (navigator.mediaSession && typeof MediaMetadata !== 'undefined') {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: e.title,
      artist: e.show_title,
      album: 'Primer English',
    });
  }
}
async function play() {
  playError = '';
  try {
    if (media.ended || media.currentTime === media.duration) seek(0);
    await media.play();
  } catch (error) {
    if (error.name === 'AbortError') return;
    playError = '再生できませんでした。通信を確認して再生を押してください。';
    media.dispatchEvent(new Event('playbackfeedback'));
  }
}
export function startPlayer(e) {
  load(e);
  // Safari needs play() during the originating tap, before any route fetch.
  void play();
  location.hash = '/play/' + e.id;
}
function seek(target) {
  const duration = currentDuration();
  const next = Math.max(0, duration ? Math.min(target, duration) : target);
  if (!Number.isFinite(next)) return;
  if (next !== media.currentTime && !media.paused) {
    dispatchTracking(
      tracker.onBeforeSeek(media.currentTime, duration, {
        paused: media.paused,
        hidden: isHidden(),
        playbackRate: media.playbackRate,
      }),
    );
  }
  // WebKit can leave a seek to the endpoint marked as playing.
  if (next === media.duration && !media.paused) media.pause();
  media.currentTime = next;
}
media.addEventListener('play', () => {
  listenFeedback = '';
  tracker.onPlay(media.currentTime, { seeking: media.seeking });
});
media.addEventListener('seeking', () => {
  dispatchTracking(
    tracker.onSeeking(currentDuration(), {
      hidden: isHidden(),
      playbackRate: media.playbackRate,
    }),
  );
});
media.addEventListener('seeked', () => {
  tracker.onSeeked(media.currentTime, currentDuration(), {
    paused: media.paused,
  });
});
media.addEventListener('timeupdate', () => {
  dispatchTracking(
    tracker.onTimeUpdate(media.currentTime, currentDuration(), {
      paused: media.paused,
      seeking: media.seeking,
      hidden: isHidden(),
      playbackRate: media.playbackRate,
    }),
  );
});
media.addEventListener('pause', () => {
  dispatchTracking(
    tracker.onPause(media.currentTime, currentDuration(), {
      ended: media.ended,
      hidden: isHidden(),
      playbackRate: media.playbackRate,
    }),
  );
});
media.addEventListener('error', () => {
  dispatchTracking(
    tracker.onError(media.currentTime, currentDuration(), {
      hidden: isHidden(),
      playbackRate: media.playbackRate,
    }),
  );
});
function flushOnLeave() {
  if (active) {
    dispatchTracking(
      tracker.onHide(media.currentTime, currentDuration(), {
        paused: media.paused,
        seeking: media.seeking,
        playbackRate: media.playbackRate,
      }),
    );
  }
  flushPlayQueue({ keepalive: true });
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushOnLeave();
  else flushPlayQueue();
});
window.addEventListener('pagehide', flushOnLeave);
window.addEventListener('online', () => flushPlayQueue());
media.addEventListener('ended', () => {
  const target = active;
  dispatchTracking(
    tracker.onEnded(media.currentTime, currentDuration(target), {
      hidden: isHidden(),
      playbackRate: media.playbackRate,
    }),
    target,
  );
});
void flushPlayQueue();
export function waitPendingPlay() {
  return pendingPlay;
}
const rewind = () => seek(media.currentTime - skipSeconds);
const forward = () => seek(media.currentTime + skipSeconds);

if (navigator.mediaSession) {
  for (const event of ['play', 'pause', 'ended']) {
    media.addEventListener(event, () => {
      navigator.mediaSession.playbackState = media.paused
        ? 'paused'
        : 'playing';
    });
  }
  const handlers = {
    play,
    pause: () => media.pause(),
    seekbackward: rewind,
    seekforward: forward,
    seekto: (details) => seek(details.seekTime),
  };
  for (const [name, handler] of Object.entries(handlers)) {
    try {
      navigator.mediaSession.setActionHandler(name, handler);
    } catch {
      /* Unsupported on this device. */
    }
  }
}
export function currentPlayback() {
  return active;
}
export function playerView({ episode: e, primer, segments }) {
  load(e);
  const outline = primer?.outline || [],
    vocabulary = primer?.vocabulary || [];
  app.innerHTML =
    back('episodes/' + e.id, 'エピソードに戻る') +
    heading(e.title, e.show_title, true) +
    '<section class="player">' +
    (outline.length ? '<dl id="chapter"><dt>今の話題</dt><dd></dd></dl>' : '') +
    '<label class="field">再生位置<input id="seek" type="range" min="0" step="0.1" value="0"></label>' +
    '<div class="toolbar"><div class="playback-status"><p class="time" id="progress"></p>' +
    '<p class="meta" id="episode-plays"></p></div>' +
    iconButton('restart', '最初に戻る', { id: 'restart', kind: 'quiet' }) + '</div>' +
    '<p class="listen-feedback" role="status" id="listen-feedback"></p>' +
    '<label class="field">再生速度<select id="speed">' +
    speeds
      .map((s) => '<option value="' + s + '">' + s.toFixed(1) + '倍</option>')
      .join('') +
    '</select></label>' +
    '<p role="status" id="feedback"></p><div class="transcript-reader">' +
    (segments.length
      ? '<details id="transcript"><summary>文字起こし</summary><ol class="transcript-list" tabindex="0" aria-label="時刻付きの文字起こし">' +
        segments
          .map(
            (s, i) =>
              '<li data-segment="' +
              i +
              '"><button type="button" class="transcript-jump"><span class="time">' +
              clock(s.start) +
              '</span> <span lang="en">' +
              esc(s.text) +
              '</span></button></li>',
          )
          .join('') +
        '</ol></details>'
      : '') +
    '<div class="controls" role="group" aria-label="再生操作">' +
    iconButton('rewind', skipSeconds + '秒戻る', { id: 'rewind' }) +
    iconButton('play', '再生', { id: 'toggle', kind: 'primary' }) +
    iconButton('forward', skipSeconds + '秒進む', { id: 'forward' }) +
    '</div></div></section>' +
    (vocabulary.length
      ? '<section><h2>英語表現</h2><ul class="vocab-list">' +
        vocabulary
          .map(
            (v, i) =>
              '<li><button data-vocab="' +
              i +
              '"><span class="time">' +
              clock(v.start_sec) +
              '</span>　<span lang="en">' +
              esc(v.term) +
              '</span></button>　' +
              esc(v.meaning_ja) +
              '</li>',
          )
          .join('') +
        '</ul></section>'
      : '');
  const find = (id) => app.querySelector('#' + id);
  const slider = find('seek'),
    toggle = find('toggle'),
    progress = find('progress'),
    episodePlays = find('episode-plays'),
    listenFeedbackEl = find('listen-feedback'),
    chapter = find('chapter'),
    chapterTitle = chapter?.querySelector('dd'),
    feedback = find('feedback');
  const entries = app.querySelectorAll('[data-segment]');
  let selected = -1;
  const transcript = find('transcript');
  const list = transcript?.querySelector('.transcript-list');
  function followCurrent() {
    const row = entries[selected];
    if (!transcript?.open || !row) return;
    const pane = list.getBoundingClientRect();
    const line = row.getBoundingClientRect();
    if (line.top < pane.top || line.bottom > pane.bottom) {
      // Scroll only the transcript, leaving the controls and page focus in place.
      list.scrollTop += line.top - pane.top - Math.max(0, (list.clientHeight - line.height) / 2);
    }
  }
  function update(event) {
    const t = media.currentTime;
    const duration = Number.isFinite(media.duration)
      ? media.duration
      : e.duration;
    slider.disabled = !duration;
    slider.max = duration || 0;
    slider.value = t;
    slider.setAttribute('aria-valuetext', clock(t));
    progress.textContent =
      clock(t) + ' / ' + (duration ? clock(duration) : '–');
    episodePlays.textContent =
      'この回 ' + Number(active?.play_count || 0) + '回再生';
    listenFeedbackEl.textContent = listenFeedback;
    const toggleLabel = media.paused ? '再生' : '一時停止';
    // timeupdate runs several times a second, so redraw the icon only when the state changes.
    if (toggle.getAttribute('aria-label') !== toggleLabel) {
      toggle.setAttribute('aria-label', toggleLabel);
      toggle.innerHTML = icon(media.paused ? 'play' : 'pause');
    }
    const shouldSyncSelection =
      !event ||
      !media.paused ||
      event.type === 'seeked' ||
      event.type === 'play' ||
      event.type === 'ended';
    if (chapter && shouldSyncSelection) {
      const here = outline.findLast((o) => o.start_sec <= t);
      const label = here?.title_ja?.trim();
      const title = label || '–';
      chapter.toggleAttribute('data-empty', !label);
      if (chapterTitle.textContent !== title) chapterTitle.textContent = title;
    }
    let changed = false;
    if (shouldSyncSelection) {
      const index = segments.findLastIndex((s) => s.start <= t);
      // On natural `ended`, only advance forward (never regress on clock rounding).
      if (event?.type !== 'ended' || index > selected) {
        changed = index !== selected;
        if (changed) {
          entries[selected]?.removeAttribute('aria-current');
          entries[index]?.setAttribute('aria-current', 'time');
          selected = index;
        }
      }
    }
    if ((changed && !media.paused) || event?.type === 'seeked' || event?.type === 'play')
      followCurrent();
    feedback.textContent = media.error
      ? '音声を読み込めませんでした。通信を確認して再生を押してください。'
      : playError;
  }
  const controller = new AbortController();
  for (const name of [
    'loadedmetadata',
    'durationchange',
    'seeked',
    'timeupdate',
    'play',
    'pause',
    'ended',
    'error',
    'playbackfeedback',
  ])
    media.addEventListener(name, update, { signal: controller.signal });
  dispose = () => controller.abort();
  toggle.onclick = () => {
    if (media.paused || media.error) {
      if (media.error) {
        media.load();
        tracker.onSeeked(0, currentDuration(), { paused: true });
      }
      void play();
    } else media.pause();
  };
  find('restart').onclick = () => seek(0);
  find('rewind').onclick = rewind;
  find('forward').onclick = forward;
  if (transcript) transcript.ontoggle = () => {
    if (transcript.open) {
      followCurrent();
      transcript.parentElement.scrollIntoView({ block: 'nearest' });
    }
  };
  slider.oninput = () => seek(Number(slider.value));
  const rate = find('speed');
  rate.value = String(speed);
  rate.onchange = () => {
    speed = Number(rate.value);
    media.defaultPlaybackRate = speed;
    media.playbackRate = speed;
    localStorage.setItem('primer-speed', String(speed));
  };
  function jumpTo(target) {
    seek(target);
    void play();
  }
  if (list)
    list.onclick = (event) => {
      const item = event.target.closest('.transcript-jump')?.closest('[data-segment]');
      const seg = item && segments[Number(item.dataset.segment)];
      if (seg) jumpTo(seg.start);
    };
  for (const target of app.querySelectorAll('[data-vocab]'))
    target.onclick = () => jumpTo(vocabulary[target.dataset.vocab].start_sec);
  update();
}
