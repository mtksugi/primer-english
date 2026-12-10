import { app, esc, request, back, button } from './view.js';
import { library, showLibrary } from './library.js';
import {
  currentPlayback,
  leavePlayer,
  playerView,
  startPlayer,
  waitPendingPlay,
} from './player.js';
import { episodeView } from './episode.js';
import { loadExpressions } from './expression-index.js';
import { reviewView } from './review.js';
import { enablePronunciation } from './pronunciation.js';
import { refreshProgress } from './progress.js';

const stopPronunciation = enablePronunciation(app, document.querySelector('#media'));
let generation = 0;
let poll;
async function route({ returnSourceId } = {}) {
  stopPronunciation();
  clearTimeout(poll);
  leavePlayer();
  const current = ++generation;
  const [, area, id, source] = location.hash.slice(1).split('/');
  const reviewLink = document.querySelector('.review-link');
  if (area === 'review') reviewLink.setAttribute('aria-current', 'location');
  else reviewLink.removeAttribute('aria-current');
  app.innerHTML = '<p role="status">読み込み中…</p>';
  try {
    if (!area) {
      const data = await request('shows');
      if (current === generation) library(data);
    } else if (area === 'review') {
      const expressions = await loadExpressions(request, () => current === generation);
      if (current === generation) reviewView(expressions, returnSourceId);
    } else if (area === 'shows') {
      await waitPendingPlay();
      const data = await request('shows/' + encodeURIComponent(id));
      if (current === generation) showLibrary(data, route);
    } else if (area === 'episodes' || area === 'play') {
      const data = await request('episodes/' + encodeURIComponent(id));
      if (current === generation) {
        function renderEpisode(latest) {
          if (area === 'play') {
            leavePlayer();
            playerView(latest);
          } else {
            episodeView(latest, route, startPlayer, source === 'review' && 'review');
          }
          if (latest.episode.status === 'working')
            poll = setTimeout(check, 3000);
        }
        async function check() {
          try {
            const updated = await request('episodes/' + encodeURIComponent(id));
            if (current !== generation) return;
            if (updated.episode.status === 'working')
              poll = setTimeout(check, 3000);
            else {
              renderEpisode(updated);
              void refreshProgress();
            }
          } catch {
            if (current !== generation) return;
            app.querySelector('[role=status]').textContent =
              '接続を確認中です。予習の処理は続いています。';
            poll = setTimeout(check, 5000);
          }
        }
        renderEpisode(data);
      }
    } else throw new Error('ページが見つかりません。');
    if (current === generation && area !== 'play' && currentPlayback()) {
      const now = currentPlayback();
      app.insertAdjacentHTML(
        'beforeend',
        '<a class="back-link" href="#/play/' +
          esc(now.id) +
          '">プレーヤーに戻る · ' +
          esc(now.title) +
          '</a>',
      );
    }
    if (current === generation)
      document.title =
        (app.querySelector('h1')?.textContent || '番組') + ' · Primer English';
  } catch (error) {
    if (current !== generation) return;
    app.innerHTML =
      back('', '番組ライブラリ') +
      '<p role="alert">' +
      esc(error.message) +
      '</p>' +
      button('retry', '再読み込み');
    app.querySelector('#retry').onclick = route;
  }
}
window.addEventListener('hashchange', event => {
  const [, area, episodeId, source] = new URL(event.oldURL).hash.slice(1).split('/');
  route({ returnSourceId: area === 'episodes' && source === 'review' ? episodeId : null });
  window.scrollTo(0, 0);
  app.focus({ preventScroll: true });
});
void refreshProgress();
route();
