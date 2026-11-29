import { speakerButton } from './pronunciation.js';
import { highlightedLimit } from './vocabulary.js';
import {
  app,
  esc,
  heading,
  back,
  meta,
  act,
  request,
  clock,
  button,
} from './view.js';
function vocab(items) {
  return (
    '<ul class="vocab-list">' +
    items
      .map(
        (v) =>
          '<li class="expression-row"><details><summary><strong lang="en">' +
          esc(v.term) +
          '</strong>　' +
          esc(v.meaning_ja) +
          '</summary><blockquote lang="en">' +
          esc(v.example_en) +
          '</blockquote></details>' + speakerButton(v.term) + '</li>',
      )
      .join('') +
    '</ul>'
  );
}
export function episodeView({ episode: e, primer }, reload, onPlay, reviewPage) {
  app.innerHTML =
    (reviewPage ? back(reviewPage, '表現の復習') : back('shows/' + e.show_id, e.show_title)) + heading(e.title, meta(e), true);
  if (primer) {
    app.insertAdjacentHTML(
      'beforeend',
      '<section class="panel"><h2>何について話すか</h2><p class="summary">' +
        esc(primer.summary_ja) +
        '</p></section>' +
        '<section><h2>話の流れ</h2><ol class="outline-list">' +
        primer.outline
          .map(
            (o) =>
              '<li><span class="time">' +
              clock(o.start_sec) +
              '</span>　' +
              esc(o.title_ja) +
              '</li>',
          )
          .join('') +
        '</ol></section>' +
        '<section><h2>耳に入れておきたい表現</h2>' +
        vocab(primer.vocabulary.slice(0, highlightedLimit)) +
        '</section>' +
        '<details><summary>背景知識</summary><p>' +
        esc(primer.background_ja) +
        '</p></details>' +
        (primer.vocabulary.length > highlightedLimit
          ? '<details><summary>ほかの英語表現</summary>' +
            vocab(primer.vocabulary.slice(highlightedLimit)) +
            '</details>'
          : ''),
    );
  } else {
    app.insertAdjacentHTML(
      'beforeend',
      '<p class="description" lang="en">' +
        esc(e.description) +
        '</p>' +
        (e.status === 'working'
          ? '<p role="status" class="notice">予習を作成中です。ほかの回を見ている間も続きます。</p>'
          : (e.status === 'failed'
              ? '<p role="alert" class="error">' + esc(e.error) + '</p>'
              : '') +
            button(
              'prepare',
              e.status === 'failed' ? 'もう一度試す' : '予習を作る',
              'primary',
            ) +
            '<p role="status"></p>'),
    );
  }
  app.insertAdjacentHTML(
    'beforeend',
    button(
      'play',
      primer ? '再生する' : 'そのまま聴く',
      primer ? 'primary' : 'secondary',
    ),
  );
  app.querySelector('#play').onclick = () => onPlay(e);
  const prepare = app.querySelector('#prepare');
  if (prepare)
    prepare.onclick = () =>
      act(prepare, app.querySelector('[role=status]'), async () => {
        await request('episodes/' + e.id + '/prepare', {});
        if (prepare.isConnected) await reload();
      });
}
