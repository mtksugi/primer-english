import { speakerButton } from './pronunciation.js';
import { normalizeText } from './expression-index.js';
import { app, back, button, esc, heading } from './view.js';

const batchSize = 40;
let query = '';
let limit = batchSize;
let lastSource = '';

function entryRow({ term, meanings }) {
  const translations = [...meanings.keys()];
  const sources = translations.map(meaning => {
    const links = [...meanings.get(meaning).values()].map(({ id, title, show_title }) =>
      '<li><a href="#/episodes/' + encodeURIComponent(id) + '/review"><span lang="en">' +
      esc(title) + '</span><small lang="en">' + esc(show_title) + '</small></a></li>',
    ).join('');
    return (meanings.size > 1 ? '<p>' + esc(meaning) + '</p>' : '') +
      '<ul class="source-list">' + links + '</ul>';
  }).join('');
  return '<li class="expression-row"><div><strong lang="en">' + esc(term) + '</strong>' +
    translations.map(meaning => '<p>' + esc(meaning) + '</p>').join('') +
    '</div>' + speakerButton(term) +
    '<details class="expression-sources"' + (term === lastSource ? ' open' : '') +
    '><summary>出典<span class="sr-only">（' + esc(term) + '）</span></summary>' + sources +
    '</details></li>';
}

export function reviewView(entries, returnSourceId) {
  app.innerHTML = back('', '番組ライブラリ') + heading('表現の復習');
  if (!entries.length) {
    app.insertAdjacentHTML('beforeend', '<p>回を選んで予習を作ると、ここに英語表現と意味が表示されます。</p>');
    return;
  }
  app.insertAdjacentHTML('beforeend',
    '<label class="field">表現を検索<input type="search" placeholder="英語または日本語の意味"></label>' +
    '<p class="meta" role="status" id="result-count"></p><ul class="panel vocab-list review-index"></ul>' +
    button('more', 'さらに表示'));
  const search = app.querySelector('input');
  const list = app.querySelector('.review-index');
  const more = app.querySelector('#more');
  search.value = query;

  function render() {
    const needle = normalizeText(query);
    const matches = entries.filter(({ term, meanings }) =>
      normalizeText(term).includes(needle) || [...meanings.keys()].some(m => normalizeText(m).includes(needle)));
    list.innerHTML = matches.slice(0, limit).map(entryRow).join('');
    list.hidden = !matches.length;
    app.querySelector('#result-count').textContent = matches.length
      ? matches.length + '件' : '一致する表現がありません。';
    more.hidden = matches.length <= limit;
  }
  list.onclick = event => {
    const source = event.target.closest('.source-list a');
    if (source) lastSource = source.closest('.expression-row').querySelector('strong').textContent;
  };
  search.oninput = () => {
    query = search.value;
    limit = batchSize;
    lastSource = '';
    render();
  };
  more.onclick = () => {
    const previous = limit;
    limit += batchSize;
    render();
    list.children[previous]?.querySelector('button')?.focus();
  };
  render();
  if (returnSourceId) {
    const expanded = list.querySelector('details[open]');
    const links = expanded?.querySelectorAll('.source-list a') ?? [];
    const source = [...links].find(link => link.hash === '#/episodes/' + returnSourceId + '/review');
    source?.focus();
  }
}
