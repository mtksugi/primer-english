import { app, esc, heading, back, button, clock } from './view.js';

const media = document.querySelector('#media');
let active = null;
let dispose = () => {};
let playError = '';
let speed = Number(localStorage.getItem('primer-speed') || 1);
const speeds = [0.7, 0.8, 0.9, 1, 1.2];
if (!speeds.includes(speed)) speed = 1;

export function leavePlayer() {
  dispose();
  dispose = () => {};
}
function load(e) {
  if (active?.id === e.id && active.audio_url === e.audio_url) return;
  active = e;
  media.src = e.audio_url;
  media.defaultPlaybackRate = speed;
  media.playbackRate = speed;
  playError = '';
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
  if (Number.isFinite(next)) media.currentTime = next;
}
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
    seekbackward: () => seek(media.currentTime - 10),
    seekforward: () => seek(media.currentTime + 30),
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
    '<section class="player"><p class="current" id="chapter" hidden></p>' +
    '<label class="field">再生位置<input id="seek" type="range" min="0" step="0.1" value="0"></label><p class="time" id="progress"></p>' +
    '<div class="controls">' +
    button('rewind', '10秒戻る') +
    button('toggle', '再生', 'primary') +
    button('forward', '30秒進む') +
    '</div>' +
    '<label class="field">再生速度<select id="speed">' +
    speeds
      .map((s) => '<option value="' + s + '">' + s.toFixed(1) + '倍</option>')
      .join('') +
    '</select></label>' +
    '<p role="status" id="feedback"></p></section>' +
    (segments.length
      ? '<details id="transcript"><summary>文字起こし</summary><ol class="transcript-list">' +
        segments
          .map(
            (s, i) =>
              '<li data-segment="' +
              i +
              '"><span class="time">' +
              clock(s.start) +
              '</span> <span lang="en">' +
              esc(s.text) +
              '</span></li>',
          )
          .join('') +
        '</ol></details>'
      : '') +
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
    chapter = find('chapter'),
    feedback = find('feedback');
  const entries = app.querySelectorAll('[data-segment]');
  let selected = -1;
  function update() {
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
    toggle.textContent = media.paused ? '再生' : '一時停止';
    const here = outline.findLast((o) => o.start_sec <= t);
    chapter.hidden = !here;
    if (here) chapter.textContent = '今ここ　' + here.title_ja;
    const index = segments.findLastIndex((s) => s.start <= t && s.end > t);
    if (index !== selected) {
      entries[selected]?.removeAttribute('aria-current');
      entries[index]?.setAttribute('aria-current', 'time');
      selected = index;
    }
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
  find('rewind').onclick = () => seek(media.currentTime - 10);
  find('forward').onclick = () => seek(media.currentTime + 30);
  slider.oninput = () => seek(Number(slider.value));
  const rate = find('speed');
  rate.value = String(speed);
  rate.onchange = () => {
    speed = Number(rate.value);
    media.defaultPlaybackRate = speed;
    media.playbackRate = speed;
    localStorage.setItem('primer-speed', String(speed));
  };
  for (const target of app.querySelectorAll('[data-vocab]'))
    target.onclick = () => {
      seek(vocabulary[target.dataset.vocab].start_sec);
      void play();
    };
  update();
}
