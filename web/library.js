import {
  app,
  esc,
  request,
  heading,
  back,
  button,
  row,
  meta,
  act,
} from './view.js';
export function library({ shows, suggestions }) {
  const available = suggestions.filter(
    (s) => !shows.some((show) => show.feed_url === s.url),
  );
  app.innerHTML =
    heading('番組ライブラリ') +
    '<a class="button" href="#/review">表現の復習</a>' +
    '<div class="toolbar"><h2>登録した番組</h2>' +
    button('add', '番組を追加', 'secondary') +
    '</div>' +
    (shows.length
      ? '<div class="show-list">' +
        shows
          .map((s) =>
            row(
              'shows/' + s.id,
              s.title,
              '',
              s.count ? s.count + ' エピソード' : '',
            ),
          )
          .join('') +
        '</div>'
      : '<p>聴きたい番組を登録してください。</p>') +
    '<section class="panel" id="register" ' +
    (shows.length ? 'hidden' : '') +
    '><h2>番組を追加</h2>' +
    (available.length
      ? '<div class="actions">' +
        available.map((s, i) => button('pick-' + i, s.title)).join('') +
        '</div>'
      : '') +
    '<form><label class="field">RSSフィードのURL<input type="url" name="url" placeholder="https://…" required></label><button class="primary">登録する</button></form>' +
    '<p role="status"></p></section>';
  const panel = app.querySelector('#register');
  const form = panel.querySelector('form');
  app.querySelector('#add').onclick = () => {
    panel.hidden = false;
    form.url.focus();
  };
  for (const [i, s] of available.entries())
    panel.querySelector('#pick-' + i).onclick = () => {
      form.url.value = s.url;
      form.requestSubmit();
    };
  form.onsubmit = (event) => {
    event.preventDefault();
    const btn = form.querySelector('button');
    if (btn.disabled) return;
    act(btn, panel.querySelector('[role=status]'), async () => {
      const { id } = await request('shows', { url: form.url.value.trim() });
      if (form.isConnected) location.hash = '/shows/' + id;
    });
  };
}
const searches = new Map();
export function showLibrary({ show, episodes }, reload) {
  app.innerHTML =
    back('', '番組ライブラリ') +
    heading(show.title, '', true) +
    '<div class="toolbar"><h2>エピソード</h2>' +
    button('refresh', '一覧を更新', 'secondary') +
    '</div>' +
    '<p role="status"></p><label class="field">タイトルで検索<input type="search" autocomplete="off" placeholder="英語タイトルを入力"></label>' +
    '<div class="episode-list"></div>' +
    button('more', 'さらに表示');
  const search = app.querySelector('input'),
    list = app.querySelector('.episode-list'),
    more = app.querySelector('#more');
  search.value = searches.get(show.id)?.query || '';
  let limit = searches.get(show.id)?.limit || 40;
  function render() {
    searches.set(show.id, { query: search.value, limit });
    const query = search.value.trim().toLowerCase();
    const items = episodes.filter((e) => e.title.toLowerCase().includes(query));
    list.innerHTML =
      items
        .slice(0, limit)
        .map((e) =>
          row(
            'episodes/' + e.id,
            e.title,
            e.description?.slice(0, 140),
            [meta(e), e.status === 'ready' ? '予習あり' : '']
              .filter(Boolean)
              .join(' · '),
          ),
        )
        .join('') || '<p>該当するエピソードがありません。</p>';
    more.hidden = items.length <= limit;
  }
  search.oninput = () => {
    limit = 40;
    render();
  };
  more.onclick = () => {
    limit += 40;
    render();
  };
  const refresh = app.querySelector('#refresh');
  refresh.onclick = () =>
    act(refresh, app.querySelector('[role=status]'), async () => {
      await request('shows/' + show.id + '/refresh', {});
      if (refresh.isConnected) await reload();
    });
  render();
}
