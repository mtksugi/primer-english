export const app =
  typeof document !== 'undefined' ? document.querySelector('#app') : null;
export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  );
export function clock(value) {
  if (!Number.isFinite(Number(value))) return '–';
  const sec = Math.max(0, Math.floor(value));
  const parts = [Math.floor(sec / 60), String(sec % 60).padStart(2, '0')];
  if (sec >= 3600)
    parts.splice(
      0,
      1,
      Math.floor(sec / 3600),
      String(parts[0] % 60).padStart(2, '0'),
    );
  return parts.join(':');
}
export function formatDuration(seconds) {
  const totalMin = Math.floor(Math.max(0, Number(seconds) || 0) / 60);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours === 0) return totalMin + '分';
  if (mins === 0) return hours + '時間';
  return hours + '時間' + mins + '分';
}
export function formatDelta(seconds) {
  const sec = Math.max(0, Math.round(Number(seconds) || 0));
  if (sec < 60) return sec + '秒';
  return formatDuration(sec);
}
function episodeDuration(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return '';
  return formatDelta(Math.max(1, Math.round(num)));
}
export function meta(e) {
  const date = e?.published ? new Date(e.published) : null;
  return [
    date && !isNaN(date) && date.toLocaleDateString('ja-JP') + ' 配信',
    episodeDuration(e?.duration),
  ]
    .filter(Boolean)
    .join(' · ');
}
export const back = (href, title) =>
  '<a class="back-link" href="#/' + href + '">‹ ' + esc(title) + '</a>';
export const heading = (title, sub = '', english = false) =>
  '<header class="page-head"><h1' +
  (english ? ' lang="en"' : '') +
  '>' +
  esc(title) +
  '</h1>' +
  (sub ? '<p>' + esc(sub) + '</p>' : '') +
  '</header>';
export const button = (id, label, kind = '') =>
  '<button type="button" id="' +
  id +
  '" class="' +
  kind +
  '">' +
  esc(label) +
  '</button>';
const skipLabel = '<text x="12" y="16.2" text-anchor="middle" font-size="9" font-weight="700" fill="currentColor" stroke="none">10</text>';
const icons = {
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>',
  pause: '<path d="M8 5v14M16 5v14" stroke-width="4"/>',
  rewind: '<path d="M12 4.5a8.5 8.5 0 1 1-8.5 8.5M14.5 1.5l-3 3 3 3"/>' + skipLabel,
  forward: '<path d="M12 4.5a8.5 8.5 0 1 0 8.5 8.5M9.5 1.5l3 3-3 3"/>' + skipLabel,
  restart: '<path d="M6 5v14"/><path d="M19 5v14L9.5 12z" fill="currentColor"/>',
  edit: '<path d="M4 20l1-4.5L16.5 4 20 7.5 8.5 19zM14 6.5l3.5 3.5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  speaker: '<path d="M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6m2.5-9a8 8 0 0 1 0 12"/>',
};
export const icon = (name) =>
  '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
  icons[name] +
  '</svg>';
// Use only for symbols that docs/ui-design.md allows without visible text.
export const iconButton = (name, label, { id, kind = '', attrs = '' } = {}) =>
  '<button type="button"' +
  (id ? ' id="' + id + '"' : '') +
  ' class="icon-button ' +
  kind +
  '" aria-label="' +
  esc(label) +
  '"' +
  attrs +
  '>' +
  icon(name) +
  '</button>';
export function row(href, title, { detail, info, badge } = {}) {
  const metadata = [
    badge && '<span class="row-badge">' + esc(badge) + '</span>',
    info && '<span>' + esc(info) + '</span>',
  ].filter(Boolean).join(' ');
  return (
    '<a class="list-row" href="#/' +
    esc(href) +
    '"><span class="row-body"><strong lang="en" class="row-title">' +
    esc(title) +
    '</strong>' +
    (metadata ? '<span class="row-meta meta">' + metadata + '</span>' : '') +
    (detail ? '<span class="description">' + esc(detail) + '</span>' : '') +
    '</span><span aria-hidden="true" class="chevron">›</span></a>'
  );
}
export async function request(path, body, options = {}) {
  const res = await fetch(
    '/api/' + path,
    body === undefined
      ? options
      : {
          ...options,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  if (!res.headers.get('content-type')?.includes('application/json'))
    throw new Error(
      '接続またはログイン状態を確認して、ページを再読み込みしてください。',
    );
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '読み込めませんでした。');
  return data;
}
export async function act(control, notice, work) {
  control.disabled = true;
  notice.textContent = '処理中…';
  try {
    await work();
    notice.textContent = '';
  } catch (e) {
    notice.textContent = e.message;
  } finally {
    control.disabled = false;
  }
}
