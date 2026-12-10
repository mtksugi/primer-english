import { esc, request } from './view.js';

const STORAGE_KEY = 'primer-celebrated-milestones';
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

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

const MILESTONES = [
  {
    id: 'plays-1',
    priority: 10,
    test: (s) => s.total_plays >= 1,
    title: '最初の1回を聞き切りました！',
    body: (s) => 'いいスタートです。累計 ' + formatDuration(s.total_seconds) + '。',
  },
  {
    id: 'streak-3',
    priority: 20,
    test: (s) => s.streak_days >= 3,
    title: '3日連続クリア！',
    body: (s) => '習慣のリズムができてきました。今週は ' + formatDuration(s.week_seconds) + ' 聴いています。',
  },
  {
    id: 'hours-1',
    priority: 25,
    test: (s) => s.total_seconds >= 3600,
    title: '累計1時間突破！',
    body: (s) => 'ここまで ' + s.total_plays + '回再生。着実に積み上がっています。',
  },
  {
    id: 'expr-30',
    priority: 28,
    test: (s) => s.expression_count >= 30,
    title: '出会った表現が30個を超えました！',
    body: () => '耳になじむ表現が少しずつ増えています。',
  },
  {
    id: 'hours-3',
    priority: 30,
    test: (s) => s.total_seconds >= 3 * 3600,
    title: '累計3時間突破！',
    body: (s) => '映画1〜2本ぶんの英語を聴きました。',
  },
  {
    id: 'streak-7',
    priority: 35,
    test: (s) => s.streak_days >= 7,
    title: '7日連続クリア！',
    body: (s) => '1週間途切れず続いています。今週は ' + formatDuration(s.week_seconds) + '。',
  },
  {
    id: 'plays-10',
    priority: 38,
    test: (s) => s.total_plays >= 10,
    title: '通算10回再生達成！',
    body: (s) => '累計 ' + formatDuration(s.total_seconds) + '。繰り返し聴く力が効いてきます。',
  },
  {
    id: 'hours-5',
    priority: 40,
    test: (s) => s.total_seconds >= 5 * 3600,
    title: '累計5時間突破！',
    body: (s) => 'ここまで ' + s.total_plays + '回再生しています。',
  },
  {
    id: 'expr-50',
    priority: 42,
    test: (s) => s.expression_count >= 50,
    title: '出会った表現が50個に到達！',
    body: () => '表現の復習ページも充実してきました。',
  },
  {
    id: 'hours-10',
    priority: 50,
    test: (s) => s.total_seconds >= 10 * 3600,
    title: '累計10時間突破！',
    body: () => '映画5本ぶんの英語を聴き込みました。',
  },
  {
    id: 'streak-14',
    priority: 55,
    test: (s) => s.streak_days >= 14,
    title: '14日連続クリア！',
    body: () => '2週間継続です。完全に日々の習慣になっています。',
  },
  {
    id: 'expr-100',
    priority: 58,
    test: (s) => s.expression_count >= 100,
    title: '出会った表現が100個突破！',
    body: () => 'これだけの表現に音声つきで触れてきました。',
  },
  {
    id: 'plays-30',
    priority: 60,
    test: (s) => s.total_plays >= 30,
    title: '通算30回再生達成！',
    body: (s) => '累計 ' + formatDuration(s.total_seconds) + ' まで積み上がりました。',
  },
  {
    id: 'hours-25',
    priority: 65,
    test: (s) => s.total_seconds >= 25 * 3600,
    title: '累計25時間突破！',
    body: () => '年150時間目標の6分の1を超えました。',
  },
  {
    id: 'streak-30',
    priority: 70,
    test: (s) => s.streak_days >= 30,
    title: '30日連続クリア！',
    body: () => '1か月毎日英語に触れ続けました。',
  },
  {
    id: 'hours-50',
    priority: 80,
    test: (s) => s.total_seconds >= 50 * 3600,
    title: '累計50時間突破！',
    body: () => '年150時間目標の3分の1に到達しました。',
  },
  {
    id: 'hours-100',
    priority: 90,
    test: (s) => s.total_seconds >= 100 * 3600,
    title: '累計100時間突破！',
    body: () => '大きな節目です。確実に耳が鍛えられています。',
  },
  {
    id: 'hours-150',
    priority: 100,
    test: (s) => s.total_seconds >= 150 * 3600,
    title: '年間目標150時間達成！',
    body: () => '素晴らしい積み上げです。',
  },
];

function readSeen() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return new Set(Array.isArray(raw) ? raw : []);
  } catch {
    return new Set();
  }
}

function writeSeen(set) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...set]));
  } catch {
    /* Ignore storage quota errors. */
  }
}

export function pickNewMilestone(summary) {
  const seen = readSeen();
  const newlyReached = MILESTONES.filter(
    (m) => !seen.has(m.id) && m.test(summary),
  );
  if (!newlyReached.length) return null;
  for (const m of newlyReached) seen.add(m.id);
  writeSeen(seen);
  newlyReached.sort((a, b) => b.priority - a.priority);
  return newlyReached[0];
}

function formatDayLabel(day) {
  const [y, m, d] = day.date.split('-').map(Number);
  const w = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const amount = day.seconds > 0 ? formatDelta(day.seconds) : '記録なし';
  return `${m}/${d}（${w}）: ${amount}`;
}

function buildHeatmapColumns(days) {
  if (!days.length) return [];
  const [y, m, d] = days[0].date.split('-').map(Number);
  const firstDow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const padded = [
    ...Array.from({ length: firstDow }, () => null),
    ...days,
  ];
  const cols = [];
  for (let i = 0; i < padded.length; i += 7) {
    cols.push(padded.slice(i, i + 7));
  }
  return cols;
}

let latestSummary = null;
let detailOpen = false;
let initialized = false;
let requestSeq = 0;

const stripEl = () => document.querySelector('#progress-strip');
const celebrationEl = () => document.querySelector('#celebration');

function safeLevel(level) {
  const n = Number(level);
  return Number.isInteger(n) && n >= 0 && n <= 4 ? n : 0;
}

function renderStrip() {
  const host = stripEl();
  if (!host || !latestSummary) return;
  const activeEl = document.activeElement;
  let restoreSelector = null;
  if (activeEl && host.contains(activeEl)) {
    if (activeEl.closest('.detail-close')) restoreSelector = '.detail-close';
    else if (activeEl.closest('.progress-trigger')) restoreSelector = '.progress-trigger';
  }
  const s = latestSummary;
  const recent7 = s.days.slice(-7);
  const goalPct = Math.min(
    100,
    Math.round((s.total_seconds / Math.max(1, s.annual_goal_seconds)) * 1000) /
      10,
  );
  const goalHours = Math.round(s.annual_goal_seconds / 3600);
  const goalPctLabel = goalPct.toFixed(goalPct >= 10 ? 0 : 1);
  const goalValueText =
    formatDuration(s.total_seconds) +
    ' / ' +
    goalHours +
    '時間（' +
    goalPctLabel +
    '%）';
  const cols = buildHeatmapColumns(s.days);

  host.hidden = false;
  host.innerHTML =
    '<div class="progress-inner">' +
    '<button type="button" class="progress-trigger" aria-expanded="' +
    String(detailOpen) +
    '" aria-controls="progress-detail">' +
    '<span class="sr-only">聴取の記録 </span>' +
    '<span class="mini-grass" aria-hidden="true">' +
    recent7
      .map(
        (day) =>
          '<span class="grass-cell" data-level="' +
          esc(safeLevel(day.level)) +
          '"' +
          (day.date === s.today ? ' data-today="true"' : '') +
          '></span>',
      )
      .join('') +
    '</span>' +
    '<span class="progress-brief">' +
    '<strong>累計 ' +
    esc(formatDuration(s.total_seconds)) +
    '</strong>' +
    '<span class="progress-sep" aria-hidden="true">·</span>' +
    '<span>表現 ' +
    esc(s.expression_count) +
    '</span>' +
    '</span>' +
    '<span class="progress-caret" aria-hidden="true">' +
    (detailOpen ? '▴' : '▾') +
    '</span>' +
    '</button>' +
    '<div id="progress-detail" class="progress-detail"' +
    (detailOpen ? '' : ' hidden') +
    '>' +
    '<dl class="progress-stats">' +
    '<div><dt>累計</dt><dd>' +
    esc(formatDuration(s.total_seconds)) +
    '</dd></div>' +
    '<div><dt>今週</dt><dd>' +
    esc(formatDuration(s.week_seconds)) +
    '</dd></div>' +
    '<div><dt>連続</dt><dd>' +
    esc(s.streak_days) +
    '日</dd></div>' +
    '<div><dt>出会った表現</dt><dd>' +
    esc(s.expression_count) +
    '個</dd></div>' +
    '</dl>' +
    '<div class="goal-block">' +
    '<div class="goal-head"><span>年間目標 ' +
    esc(goalHours) +
    '時間</span><span class="meta">' +
    esc(formatDuration(s.total_seconds)) +
    '（' +
    esc(goalPctLabel) +
    '%）</span></div>' +
    '<div class="goal-track" role="progressbar" aria-label="年間聴取目標の進捗" aria-valuemin="0" aria-valuemax="' +
    esc(s.annual_goal_seconds) +
    '" aria-valuenow="' +
    esc(Math.min(s.total_seconds, s.annual_goal_seconds)) +
    '" aria-valuetext="' +
    esc(goalValueText) +
    '"><div class="goal-fill" style="width:' +
    esc(goalPct) +
    '%"></div></div>' +
    '</div>' +
    '<div class="heatmap-wrap">' +
    '<div class="heatmap-head"><span>直近12週間</span><span class="heatmap-legend" aria-hidden="true">少' +
    [0, 1, 2, 3, 4]
      .map((lv) => '<span class="grass-cell" data-level="' + lv + '"></span>')
      .join('') +
    '多</span></div>' +
    '<div class="heatmap-grid" role="img" aria-label="直近12週間の聴取カレンダー">' +
    cols
      .map(
        (col) =>
          '<div class="heatmap-col">' +
          col
            .map((day) =>
              day
                ? '<span class="grass-cell" data-level="' +
                  esc(safeLevel(day.level)) +
                  '"' +
                  (day.date === s.today ? ' data-today="true"' : '') +
                  ' title="' +
                  esc(formatDayLabel(day)) +
                  '"></span>'
                : '<span class="grass-cell is-pad" aria-hidden="true"></span>',
            )
            .join('') +
          '</div>',
      )
      .join('') +
    '</div>' +
    '</div>' +
    '<div class="detail-foot"><button type="button" class="quiet detail-close">閉じる</button></div>' +
    '</div>' +
    '</div>';

  const trigger = host.querySelector('.progress-trigger');
  const closeBtn = host.querySelector('.detail-close');
  trigger.onclick = () => {
    detailOpen = !detailOpen;
    renderStrip();
    host.querySelector('.progress-trigger')?.focus();
  };
  closeBtn.onclick = () => {
    detailOpen = false;
    renderStrip();
    host.querySelector('.progress-trigger')?.focus();
  };
  if (restoreSelector) {
    const target =
      (restoreSelector === '.detail-close' && !detailOpen
        ? host.querySelector('.progress-trigger')
        : host.querySelector(restoreSelector)) || host.querySelector('.progress-trigger');
    target?.focus();
  }
}

function showCelebration(milestone, summary) {
  const layer = celebrationEl();
  if (!layer) return;
  const pieces = Array.from({ length: 18 }, (_, i) => {
    const left = Math.round(((i + 0.5) / 18) * 100);
    const delay = (i % 6) * 0.08;
    const hue = (i * 47) % 360;
    return (
      '<span class="confetti-piece" style="--x:' +
      left +
      '%;--delay:' +
      delay +
      's;--color:hsl(' +
      hue +
      ' 78% 55%)"></span>'
    );
  }).join('');

  layer.innerHTML =
    '<div class="confetti-stage" aria-hidden="true">' +
    pieces +
    '</div>' +
    '<div class="celebration-card">' +
    '<div class="celebration-body">' +
    '<strong>' +
    esc(milestone.title) +
    '</strong>' +
    '<p>' +
    esc(milestone.body(summary)) +
    '</p>' +
    '</div>' +
    '<button type="button" class="quiet celebration-close">閉じる</button>' +
    '</div>';

  layer.querySelector('.celebration-close').onclick = () => {
    layer.innerHTML = '';
    const fallback =
      stripEl()?.querySelector('.progress-trigger') ||
      document.querySelector('#app');
    fallback?.focus();
  };
}

export function currentProgress() {
  return latestSummary;
}

export async function refreshProgress() {
  if (!initialized) {
    initialized = true;
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && detailOpen) {
        detailOpen = false;
        renderStrip();
        stripEl()?.querySelector('.progress-trigger')?.focus();
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void refreshProgress();
    });
  }
  const seq = ++requestSeq;
  try {
    const summary = await request('progress');
    if (seq !== requestSeq) return latestSummary;
    latestSummary = summary;
    renderStrip();
    const milestone = pickNewMilestone(summary);
    if (milestone) showCelebration(milestone, summary);
    return summary;
  } catch {
    return null;
  }
}
