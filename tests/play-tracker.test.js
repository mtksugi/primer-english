import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPlayQueue,
  createPlayTracker,
  PLAY_PROGRESS_STORAGE_KEY,
  PLAY_QUEUE_STORAGE_KEY,
} from '../web/play-tracker.js';

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
    dump: () => Object.fromEntries(data),
  };
}

const sec = (s) => 1_000_000 + s * 1000;

test('counts a play at 80% without waiting for ended, and records remaining tail as partial without double-counting', () => {
  const storage = memoryStorage();
  const tracker = createPlayTracker({ storage });
  const duration = 360; // 6 min -> 80% is 288s

  tracker.switchEpisode('ep1', { now: sec(0) });
  tracker.onPlay(0, { now: sec(0) });

  // Just below 80% -> no completion yet.
  assert.equal(tracker.onTimeUpdate(287, duration, { now: sec(287) }), null);

  // Reaches 80% -> completes immediately.
  const complete = tracker.onTimeUpdate(288, duration, { now: sec(288) });
  assert.deepEqual(complete, {
    type: 'complete',
    episodeId: 'ep1',
    listenedSec: 288,
    totalSessionSec: 288,
    keepalive: false,
  });

  // Continuing to the end (remaining 72s) does not count a second play,
  // but flushes the remaining 72s as a partial listening record on ended.
  assert.equal(tracker.onTimeUpdate(350, duration, { now: sec(350) }), null);
  const tail = tracker.onEnded(360, duration, { now: sec(360) });
  assert.deepEqual(tail, {
    type: 'partial',
    episodeId: 'ep1',
    listenedSec: 72,
    keepalive: false,
  });
});

test('playing full episodes repeatedly counts once per cycle without inflation', () => {
  const storage = memoryStorage();
  const tracker = createPlayTracker({ storage });
  const duration = 360;
  tracker.switchEpisode('ep1', { now: sec(0) });

  let completions = 0;
  for (let i = 0; i < 4; i++) {
    const base = i * 400;
    tracker.onPlay(0, { now: sec(base) });
    const mid = tracker.onTimeUpdate(288, duration, { now: sec(base + 288) });
    if (mid?.type === 'complete') completions += 1;
    const end = tracker.onEnded(360, duration, { now: sec(base + 360) });
    if (end?.type === 'complete') completions += 1;
  }
  assert.equal(completions, 4);
});

test('restarting near the end starts a new cycle so repeat listening counts each playthrough', () => {
  const storage = memoryStorage();
  const tracker = createPlayTracker({ storage });
  const duration = 300; // 80% = 240s

  tracker.switchEpisode('ep1', { now: sec(0) });
  tracker.onPlay(0, { now: sec(0) });
  const first = tracker.onTimeUpdate(240, duration, { now: sec(240) });
  assert.equal(first?.type, 'complete');

  // Listen to 270s (90%), then hit "最初に戻る" (seek to 0) without reaching ended.
  assert.equal(tracker.onTimeUpdate(270, duration, { now: sec(270) }), null);
  assert.equal(tracker.onBeforeSeek(270, duration, { paused: false, now: sec(270) }), null);
  assert.equal(tracker.onSeeking(duration, { now: sec(270) }), null);
  tracker.onSeeked(0, duration, { paused: false, now: sec(271) });

  // 2nd playthrough reaches 80% -> counts 2nd play.
  const second = tracker.onTimeUpdate(240, duration, { now: sec(271 + 240) });
  assert.equal(second?.type, 'complete');
  assert.equal(second.listenedSec, 270); // 30s tail from cycle 1 + 240s from cycle 2
});

test('small 10s rewind after completion does not start a new cycle', () => {
  const storage = memoryStorage();
  const tracker = createPlayTracker({ storage });
  const duration = 300; // 80% = 240s

  tracker.switchEpisode('ep1', { now: sec(0) });
  tracker.onPlay(0, { now: sec(0) });
  assert.equal(tracker.onTimeUpdate(245, duration, { now: sec(245) })?.type, 'complete');

  // Rewind 10s (245 -> 235) and replay to 290s.
  tracker.onBeforeSeek(245, duration, { paused: false, now: sec(245) });
  tracker.onSeeking(duration, { now: sec(245) });
  tracker.onSeeked(235, duration, { paused: false, now: sec(246) });
  assert.equal(tracker.onTimeUpdate(290, duration, { now: sec(301) }), null);
  assert.equal(tracker.getState().countedInCycle, true);
});

test('persists partial progress across reloads and completes when cumulative listening hits 80%', () => {
  const storage = memoryStorage();
  const duration = 300; // 80% = 240s

  // Session 1: listen 150s (50%) and pause/close.
  const firstSession = createPlayTracker({ storage });
  firstSession.switchEpisode('ep1', { now: sec(0) });
  firstSession.onPlay(0, { now: sec(0) });
  const partial = firstSession.onPause(150, duration, { now: sec(150) });
  assert.deepEqual(partial, {
    type: 'partial',
    episodeId: 'ep1',
    listenedSec: 150,
    keepalive: false,
  });

  // Session 2 (new tracker instance simulating reload): listen 90s more (150 -> 240).
  const secondSession = createPlayTracker({ storage });
  secondSession.switchEpisode('ep1', { now: sec(1000) });
  secondSession.onPlay(150, { now: sec(1000) });
  const complete = secondSession.onTimeUpdate(240, duration, { now: sec(1090) });
  assert.deepEqual(complete, {
    type: 'complete',
    episodeId: 'ep1',
    listenedSec: 90,
    totalSessionSec: 90,
    keepalive: false,
  });

  // Stored partial progress should be cleared after completion.
  assert.equal(storage.getItem(PLAY_PROGRESS_STORAGE_KEY), null);
});

test('seeking directly to the end does not count a play', () => {
  const storage = memoryStorage();
  const tracker = createPlayTracker({ storage });
  const duration = 300;

  tracker.switchEpisode('ep1', { now: sec(0) });
  tracker.onPlay(0, { now: sec(0) });
  tracker.onBeforeSeek(0, duration, { paused: false, now: sec(0) });
  tracker.onSeeking(duration, { now: sec(0) });
  tracker.onSeeked(295, duration, { paused: false, now: sec(1) });
  assert.equal(tracker.onEnded(300, duration, { now: sec(6) }), null);
});

test('falls back to ended when duration is unknown', () => {
  const storage = memoryStorage();
  const tracker = createPlayTracker({ storage });

  tracker.switchEpisode('ep-unknown', { now: sec(0) });
  tracker.onPlay(0, { now: sec(0) });
  assert.equal(tracker.onTimeUpdate(60, 0, { now: sec(60) }), null);
  const complete = tracker.onEnded(120, 0, { now: sec(120) });
  assert.deepEqual(complete, {
    type: 'complete',
    episodeId: 'ep-unknown',
    listenedSec: 120,
    totalSessionSec: 120,
    keepalive: false,
  });
});

test('switching episodes flushes previous episode progress and restores target progress', () => {
  const storage = memoryStorage();
  const tracker = createPlayTracker({ storage });
  const duration = 300;

  tracker.switchEpisode('ep1', { now: sec(0) });
  tracker.onPlay(0, { now: sec(0) });
  const switched = tracker.switchEpisode('ep2', {
    currentPos: 250, // >= 240s (80%)
    duration,
    now: sec(250),
  });
  assert.deepEqual(switched, {
    type: 'complete',
    episodeId: 'ep1',
    listenedSec: 250,
    totalSessionSec: 250,
    keepalive: false,
  });
});

test('onHide keeps running session active and sends keepalive payload', () => {
  const storage = memoryStorage();
  const tracker = createPlayTracker({ storage });
  const duration = 300;

  tracker.switchEpisode('ep1', { now: sec(0) });
  tracker.onPlay(0, { now: sec(0) });
  const hiddenPartial = tracker.onHide(120, duration, {
    paused: false,
    seeking: false,
    now: sec(120),
  });
  assert.deepEqual(hiddenPartial, {
    type: 'partial',
    episodeId: 'ep1',
    listenedSec: 120,
    keepalive: true,
  });
  // Immediate duplicate hide (e.g. visibilitychange + pagehide) does not double-send.
  assert.equal(
    tracker.onHide(120, duration, { paused: false, seeking: false, now: sec(120) + 5 }),
    null,
  );
  // Continuing playback reaches 80% and completes with only the remaining 120s.
  const complete = tracker.onTimeUpdate(240, duration, { now: sec(240) });
  assert.deepEqual(complete, {
    type: 'complete',
    episodeId: 'ep1',
    listenedSec: 120,
    totalSessionSec: 240,
    keepalive: false,
  });
});

test('jumping far back from paused state resets cycle even if play fires before seeked', () => {
  const storage = memoryStorage();
  const tracker = createPlayTracker({ storage });
  const duration = 300; // 80% = 240s, 20% = 60s, 50% rewind = 150s

  tracker.switchEpisode('ep1', { now: sec(0) });
  tracker.onPlay(0, { now: sec(0) });
  assert.equal(tracker.onTimeUpdate(240, duration, { now: sec(240) })?.type, 'complete');
  tracker.onPause(280, duration, { now: sec(280) });
  assert.equal(tracker.getState().countedInCycle, true);

  // Jump from 280s back to 80s (200s rewind >= 150s, though 80s >= 60s start band).
  // Simulate play firing while media.seeking is true, before seeked arrives.
  tracker.onPlay(80, { seeking: true, now: sec(281) });
  tracker.onSeeked(80, duration, { paused: false, now: sec(281) });
  assert.equal(tracker.getState().countedInCycle, false);

  // Listening 220s (80 -> 300) + 20s more after restart reaches 240s.
  assert.equal(tracker.onTimeUpdate(300, duration, { now: sec(501) }), null); // 220s < 240s
  tracker.onSeeked(0, duration, { paused: false, now: sec(502) });
  const second = tracker.onTimeUpdate(20, duration, { now: sec(522) });
  assert.equal(second?.type, 'complete');
});

test('onTimeUpdate recovers if runStart is null after a seek whose seeked event never fired', () => {
  const storage = memoryStorage();
  const tracker = createPlayTracker({ storage });
  const duration = 100; // 80% = 80s

  tracker.switchEpisode('ep1', { now: sec(0) });
  tracker.onPlay(0, { now: sec(0) });
  tracker.onBeforeSeek(10, duration, { paused: false, now: sec(10) });
  assert.equal(tracker.getState().runStart, null);

  // Without seeked firing, next timeupdate re-anchors runStart without inflating delta.
  assert.equal(tracker.onTimeUpdate(20, duration, { now: sec(11) }), null);
  assert.equal(tracker.getState().listened, 10);
  assert.equal(tracker.getState().runStart, 20);

  // Subsequent playback accumulates normally and completes at 10 + 70 = 80s.
  const complete = tracker.onTimeUpdate(90, duration, { now: sec(81) });
  assert.equal(complete?.type, 'complete');
});

test('rejects physically impossible forward clock warp (e.g. WebKit stale pre-seek currentTime)', () => {
  const storage = memoryStorage();
  const tracker = createPlayTracker({ storage });
  const duration = 4; // 80% = 3.2s

  tracker.switchEpisode('ep1', { now: sec(0) });
  tracker.onPlay(0, { now: sec(0) });
  assert.equal(tracker.onTimeUpdate(3.4, duration, { now: sec(3.4) })?.type, 'complete');
  tracker.onPause(3.4, duration, { now: sec(3.4) });

  // Restart to 0 and start playing.
  tracker.onSeeked(0, duration, { paused: true, now: sec(3.5) });
  assert.equal(tracker.getState().countedInCycle, false);
  tracker.onPlay(0, { now: sec(3.6) });

  // 50ms later, WebKit reports stale pre-seek currentTime 3.4 -> must NOT count as 3.4s listened.
  assert.equal(tracker.onTimeUpdate(3.4, duration, { now: sec(3.65) }), null);
  assert.equal(tracker.getState().listened, 0);
  assert.equal(tracker.getState().countedInCycle, false);
});

test('handles corrupt storage JSON, throwing storage, and negative positions', () => {
  const corrupt = memoryStorage();
  corrupt.setItem(PLAY_PROGRESS_STORAGE_KEY, '{not-json');
  const t1 = createPlayTracker({ storage: corrupt });
  t1.switchEpisode('ep1', { now: sec(0) });
  assert.equal(t1.getState().listened, 0);

  // Negative position is clamped to 0 and does not fabricate delta.
  t1.onPlay(-10, { now: sec(0) });
  assert.equal(t1.getState().runStart, 0);
  assert.equal(t1.onTimeUpdate(0, 100, { now: sec(1) }), null);
  assert.equal(t1.getState().listened, 0);

  // Throwing storage (private mode / quota exceeded) does not break tracking.
  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
    removeItem() {
      throw new Error('SecurityError');
    },
  };
  const t2 = createPlayTracker({ storage: throwingStorage });
  t2.switchEpisode('ep2', { now: sec(0) });
  t2.onPlay(0, { now: sec(0) });
  assert.equal(t2.onTimeUpdate(80, 100, { now: sec(80) })?.type, 'complete');
});

test('slider drag and repeated 10s rewinds past 50% reset cycle using maxPosInCycle', () => {
  const storage = memoryStorage();
  const tracker = createPlayTracker({ storage });
  const duration = 300; // 80% = 240s, 20% = 60s, 50% rewind = 150s

  tracker.switchEpisode('ep1', { now: sec(0) });
  tracker.onPlay(0, { now: sec(0) });
  assert.equal(tracker.onTimeUpdate(250, duration, { now: sec(250) })?.type, 'complete');
  assert.equal(tracker.getState().countedInCycle, true);

  // Simulate incremental slider drag: 250 -> 210 -> 170 -> 130 -> 90 (each step is 40s < 150s,
  // final pos 90s >= 60s start band, but total rewind from peak 250s is 160s >= 150s).
  for (const pos of [210, 170, 130, 90]) {
    tracker.onBeforeSeek(tracker.getState().lastPos, duration, { paused: false, now: sec(251) });
    tracker.onSeeking(duration, { now: sec(251) });
    tracker.onSeeked(pos, duration, { paused: false, now: sec(251) });
  }
  assert.equal(tracker.getState().countedInCycle, false);

  // Listening 210s (90 -> 300) + 30s after restart reaches 240s and counts 2nd play.
  assert.equal(tracker.onTimeUpdate(300, duration, { now: sec(461) }), null);
  tracker.onSeeked(0, duration, { paused: false, now: sec(462) });
  assert.equal(tracker.onTimeUpdate(30, duration, { now: sec(492) })?.type, 'complete');
});

test('hidden background events set keepalive: true and same-episode reload preserves state', () => {
  const storage = memoryStorage();
  const tracker = createPlayTracker({ storage });
  const duration = 300;

  tracker.switchEpisode('ep1', { now: sec(0) });
  tracker.onPlay(0, { now: sec(0) });
  const bgComplete = tracker.onTimeUpdate(240, duration, { hidden: true, now: sec(240) });
  assert.equal(bgComplete?.type, 'complete');
  assert.equal(bgComplete?.keepalive, true);

  const bgPause = tracker.onPause(275, duration, { hidden: true, now: sec(275) });
  assert.equal(bgPause?.type, 'partial');
  assert.equal(bgPause?.listenedSec, 35);
  assert.equal(bgPause?.keepalive, true);

  // Same-episode switch (e.g. R2 audio_url swap) keeps unfinished listened and flushes progress.
  const reloadTracker = createPlayTracker({ storage: memoryStorage() });
  reloadTracker.switchEpisode('ep1', { now: sec(0) });
  reloadTracker.onPlay(0, { now: sec(0) });
  reloadTracker.onTimeUpdate(120, duration, { now: sec(120) });
  const flushed = reloadTracker.switchEpisode('ep1', {
    currentPos: 150,
    duration,
    now: sec(150),
  });
  assert.equal(flushed?.type, 'partial');
  assert.equal(flushed?.listenedSec, 150);
  assert.equal(reloadTracker.getState().listened, 150);

  // Same-episode switch after completion resets countedInCycle so restarting from 0:00 counts next cycle.
  const postCompleteReload = createPlayTracker({ storage: memoryStorage() });
  postCompleteReload.switchEpisode('ep1', { now: sec(0) });
  postCompleteReload.onPlay(0, { now: sec(0) });
  assert.equal(postCompleteReload.onTimeUpdate(240, duration, { now: sec(240) })?.type, 'complete');
  assert.equal(postCompleteReload.getState().countedInCycle, true);
  postCompleteReload.switchEpisode('ep1', { currentPos: 260, duration, now: sec(260) });
  assert.equal(postCompleteReload.getState().countedInCycle, false);
  postCompleteReload.onPlay(0, { now: sec(261) });
  assert.equal(postCompleteReload.onTimeUpdate(240, duration, { now: sec(501) })?.type, 'complete');

  // onError flushes and saves progress before media.load() resets currentTime to 0.
  reloadTracker.onPlay(150, { now: sec(151) });
  reloadTracker.onTimeUpdate(200, duration, { now: sec(201) });
  const errPartial = reloadTracker.onError(200, duration, { now: sec(201) });
  assert.equal(errPartial?.type, 'partial');
  assert.equal(errPartial?.listenedSec, 50);
  assert.equal(reloadTracker.getState().listened, 200);
});

test('unknown duration uses actual end position for 80% check so tail seek does not count', () => {
  const storage = memoryStorage();
  const tracker = createPlayTracker({ storage });

  tracker.switchEpisode('ep-unknown', { now: sec(0) });
  tracker.onPlay(0, { now: sec(0) });
  tracker.onTimeUpdate(1, 0, { now: sec(1) });
  tracker.onBeforeSeek(1, 0, { paused: false, now: sec(1) });
  tracker.onSeeking(0, { now: sec(1) });
  tracker.onSeeked(119, 0, { paused: false, now: sec(2) });
  // Only 2s listened out of 120s actual end position -> does not count.
  assert.equal(tracker.onEnded(120, 0, { now: sec(3) }), null);
});

test('createPlayQueue persists pending completions across reloads and removes on success', () => {
  const storage = memoryStorage();
  const q1 = createPlayQueue({ storage });
  const entry = q1.enqueue({
    episodeId: 'ep1',
    listenedSec: 288,
    completed: true,
    totalSessionSec: 288,
    now: sec(0),
  });
  assert.equal(q1.list().length, 1);
  assert.ok(storage.getItem(PLAY_QUEUE_STORAGE_KEY));

  // New queue instance (simulating page reload after offline failure) still sees the pending completion.
  const q2 = createPlayQueue({ storage });
  assert.equal(q2.list().length, 1);
  assert.equal(q2.list()[0].id, entry.id);
  assert.equal(q2.list()[0].completed, true);

  // Removing in another tab (q2) must not be resurrected by q1.
  q2.remove(entry.id);
  assert.equal(q2.list().length, 0);
  assert.equal(q1.list().length, 0);
  assert.equal(storage.getItem(PLAY_QUEUE_STORAGE_KEY), null);
});
