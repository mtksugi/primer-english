import { app, esc, heading, back, button, clock, request } from './view.js';
import { formatDelta, refreshProgress } from './progress.js';

const media = document.querySelector('#media');
let active = null;
let dispose = () => {};
let playError = '';
let listenFeedback = '';
let runStart = null;
let lastPos = 0;
let listened = 0;
let unsentListened = 0;
let pendingPlay = Promise.resolve();
let speed = Number(localStorage.getItem('primer-speed') || 1);
const skipSeconds = 10;
const partialFlushSeconds = 30;
const speeds = [0.7, 0.8, 0.9, 1, 1.2];
if (!speeds.includes(speed)) speed = 1;

export function leavePlayer() {
  dispose();
  dispose = () => {};
}
function sendListening(
  target,
  { listenedSec, completed, totalSessionSec = 0, keepalive = false },
) {
  if (!target) return;
  const payload = { completed };
  if (Number.isFinite(listenedSec) && listenedSec >= 0) {
    payload.listened_sec = Math.round(listenedSec);
  }
  const run = async () => {
    try {
      const res = await request(
        'episodes/' + encodeURIComponent(target.id) + '/played',
        payload,
        keepalive ? { keepalive: true } : {},
      );
      if (typeof res?.play_count === 'number' && active?.id === target.id) {
        active.play_count = res.play_count;
      }
      const summary = await refreshProgress();
      if (completed && active?.id === target.id && media.paused) {
        const added = formatDelta(
          totalSessionSec || listenedSec || target.duration || 0,
        );
        const todayPart = summary
          ? '（今日 ' + formatDelta(summary.today_seconds) + '）'
          : '';
        listenFeedback = 'お疲れさま！ +' + added + todayPart;
      }
      media.dispatchEvent(new Event('playbackfeedback'));
    } catch {
      if (!completed && active?.id === target.id && listenedSec > 0) {
        unsentListened += listenedSec;
      }
    }
  };
  pendingPlay = pendingPlay.then(run, run);
}
function flushPartial(target = active, { keepalive = false } = {}) {
  if (!target || unsentListened < partialFlushSeconds) return;
  const sec = Math.round(unsentListened);
  unsentListened = 0;
  sendListening(target, { listenedSec: sec, completed: false, keepalive });
}
function load(e) {
  if (
    active?.id === e.id &&
    (active.audio_url === e.audio_url ||
      (!media.error && (!media.paused || media.currentTime > 0)))
  ) {
    if (typeof e.play_count === 'number') active.play_count = e.play_count;
    return;
  }
  if (active && active.id !== e.id) {
    flushListened(media.currentTime);
    flushPartial(active);
  }
  active = e;
  runStart = null;
  lastPos = 0;
  listened = 0;
  unsentListened = 0;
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
  const duration = Number.isFinite(media.duration)
    ? media.duration
    : active?.duration;
  const next = Math.max(0, duration ? Math.min(target, duration) : target);
  if (!Number.isFinite(next)) return;
  if (next !== media.currentTime && !media.paused)
    flushListened(media.currentTime);
  // WebKit can leave a seek to the endpoint marked as playing.
  if (next === media.duration && !media.paused) media.pause();
  media.currentTime = next;
}
function flushListened(pos = lastPos) {
  if (runStart === null) return;
  const delta = Math.max(0, pos - runStart);
  listened += delta;
  unsentListened += delta;
  runStart = null;
}
media.addEventListener('play', () => {
  listenFeedback = '';
  runStart = media.currentTime;
  lastPos = media.currentTime;
});
media.addEventListener('seeking', () => flushListened(lastPos));
media.addEventListener('seeked', () => {
  lastPos = media.currentTime;
  if (!media.paused) runStart = media.currentTime;
});
media.addEventListener('timeupdate', () => {
  if (!media.paused && !media.seeking) lastPos = media.currentTime;
});
media.addEventListener('pause', () => {
  flushListened(media.currentTime);
  if (!media.ended) flushPartial(active);
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && active) {
    if (!media.paused && !media.seeking) {
      flushListened(media.currentTime);
      runStart = media.currentTime;
    }
    flushPartial(active, { keepalive: true });
  }
});
media.addEventListener('ended', () => {
  const target = active;
  const duration = Number.isFinite(media.duration)
    ? media.duration
    : target?.duration || 0;
  flushListened(duration || media.currentTime);
  const completedSession = listened;
  const unsent = Math.round(unsentListened);
  listened = 0;
  unsentListened = 0;
  lastPos = 0;
  if (target && (duration > 0 ? completedSession >= duration * 0.5 : completedSession > 0)) {
    sendListening(target, {
      listenedSec: unsent,
      completed: true,
      totalSessionSec: Math.round(completedSession),
    });
  } else if (target && unsent >= partialFlushSeconds) {
    sendListening(target, { listenedSec: unsent, completed: false });
  }
});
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
    '<div class="toolbar"><p class="time" id="progress"></p>' +
    '<p class="meta" id="episode-plays"></p>' +
    button('restart', '最初に戻る', 'quiet') + '</div>' +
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
    button('rewind', skipSeconds + '秒戻る') +
    button('toggle', '再生', 'primary') +
    button('forward', skipSeconds + '秒進む') +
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
    toggle.textContent = media.paused ? '再生' : '一時停止';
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
    if (media.paused) {
      if (media.error) media.load();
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
