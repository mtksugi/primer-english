import { esc } from './view.js';

export function speakerButton(term) {
  const name = esc(term);
  return '<button type="button" class="speaker" data-pronounce="' + name +
    '" aria-label="' + name + ' の発音を聞く" title="発音を聞く">' +
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
    '<path d="M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6m2.5-9a8 8 0 0 1 0 12"/></svg></button>' +
    '<span class="speech-note" role="status"></span>';
}

export function enablePronunciation(root, media) {
  let active;
  let lastNote;

  function clearActive() {
    if (!active) return;
    active.button.classList.remove('speaking');
    active = undefined;
  }

  function stop() {
    if (!active) return;
    clearActive();
    window.speechSynthesis.cancel();
  }

  root.addEventListener('click', event => {
    const button = event.target.closest('button[data-pronounce]');
    if (!button) return;
    stop();
    if (lastNote) lastNote.textContent = '';
    const note = button.nextElementSibling;
    lastNote = note;
    const synth = window.speechSynthesis;
    if (!synth || typeof window.SpeechSynthesisUtterance !== 'function') {
      note.textContent = 'このブラウザでは英語の読み上げを利用できません。';
      return;
    }

    const utterance = new SpeechSynthesisUtterance(button.dataset.pronounce);
    utterance.lang = 'en-US';
    active = { button, utterance };
    button.classList.add('speaking');
    utterance.onend = () => {
      if (active?.utterance === utterance) clearActive();
    };
    const failed = () => {
      if (active?.utterance !== utterance) return;
      clearActive();
      note.textContent = '発音を再生できませんでした。端末の英語の音声設定を確認してください。';
    };
    utterance.onerror = failed;
    if (!media.paused) {
      media.pause();
      note.textContent = 'Podcastを一時停止しました。';
    }
    try {
      // Safari requires speak() during the tap, before any async work.
      synth.speak(utterance);
    } catch {
      failed();
    }
  });
  media.addEventListener('play', () => { if (!media.paused) stop(); });
  window.addEventListener('pagehide', stop);
  return stop;
}
