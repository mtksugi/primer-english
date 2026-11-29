import { app, back, esc, heading } from './view.js';

export const reviewPath = (page) => page > 1 ? 'review/' + page : 'review';

export function reviewView({ episodes, hasNext }, page) {
  const groups = episodes.map(({ id, title, show_title, expressions }) =>
    '<section class="panel review-group"><header><p class="meta" lang="en">' +
    esc(show_title) + '</p><h2><a lang="en" href="#/episodes/' +
    encodeURIComponent(id) + '/review/' + page + '">' + esc(title) +
    '</a></h2></header><dl>' +
    expressions.map(({ term, meaning_ja }) =>
      '<div><dt lang="en">' + esc(term) + '</dt><dd>' + esc(meaning_ja) + '</dd></div>',
    ).join('') + '</dl></section>',
  );
  const previous = page > 1 ? '<a class="button" href="#/' + reviewPath(page - 1) + '">前のページ</a>' : '';
  const next = hasNext ? '<a class="button" href="#/' + reviewPath(page + 1) + '">次のページ</a>' : '';
  app.innerHTML = back('', '番組ライブラリ') + heading('表現の復習') +
    (groups.join('') || '<p>' + (page === 1 && !hasNext
      ? '回を選んで予習を作ると、ここに英語表現と意味が表示されます。'
      : 'このページには復習できる表現がありません。') + '</p>') +
    (previous || next ? '<nav class="actions" aria-label="復習のページ">' + previous + next + '</nav>' : '');
}
