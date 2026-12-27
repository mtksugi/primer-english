import { esc, iconButton } from './view.js';

export function speakerButton(term) {
  return iconButton('speaker', term + ' の発音を聞く', {
    kind: 'speaker',
    attrs: ' data-pronounce="' + esc(term) + '" title="発音を聞く"',
  }) +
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
