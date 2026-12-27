import { esc, formatDelta, formatDuration, iconButton, request } from './view.js';

export { formatDelta, formatDuration };

const STORAGE_KEY = 'primer-celebrated-milestones';
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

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
    body: () => '英語の音にかなり耳が慣れてきた頃です。',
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
    body: () => '確かな積み上げが力になっています。',
  },
  {
    id: 'hours-100',
    priority: 90,
    test: (s) => s.total_seconds >= 100 * 3600,
    title: '累計100時間突破！',
    body: () => '大きな節目です。確実に耳が鍛えられています。',
  },
  {
    id: 'annual-goal',
    priority: 100,
    test: (s) =>
      s.annual_goal_seconds > 0 && s.total_seconds >= s.annual_goal_seconds,
    title: (s) =>
      '年間目標 ' + Math.round(s.annual_goal_seconds / 3600) + '時間達成！',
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
    const slice = padded.slice(i, i + 7);
    while (slice.length < 7) slice.push(null);
    cols.push(slice);
  }
  return cols;
}

function buildMonthLabels(cols) {
  const raw = cols.map((col, idx) => {
    const firstOfMonth = col.find((day) => day?.date.endsWith('-01'));
    if (firstOfMonth) return Number(firstOfMonth.date.slice(5, 7)) + '月';
    if (idx === 0) {
      const firstDay = col.find(Boolean);
      return firstDay ? Number(firstDay.date.slice(5, 7)) + '月' : '';
    }
    return '';
  });
  // Avoid overlapping the leading month label when the next month starts within 2 columns.
  if (raw[0] && (raw[1] || raw[2])) raw[0] = '';
  return raw;
}

let latestSummary = null;
let detailOpen = false;
let goalEditing = false;
let goalDraft = '';
let goalPending = null; // Hours shown while they are being saved.
let goalFailed = null; // Hours that could not be saved, kept for a retry.
let goalNote = '';
let goalNoteTimer = null;
let goalSaves = Promise.resolve();
let goalSaveSeq = 0;
let rendering = false;
let initialized = false;
let requestSeq = 0;
let celebrationTimer = null;
let celebrationFadeTimer = null;
const CELEBRATION_DURATION_MS = 6000;
const CELEBRATION_FADE_MS = 280;
const GOAL_NOTE_MS = 4000;

const stripEl = () => document.querySelector('#progress-strip');
const celebrationEl = () => document.querySelector('#celebration');

function dailyMinutesHint(hours) {
  if (!Number.isFinite(hours) || hours <= 0) return '';
  const mins = Math.max(1, Math.round((hours * 60) / 365));
  return '1日約' + mins + '分';
}

function shownGoalHours() {
  return goalPending ?? Math.round(latestSummary.annual_goal_seconds / 3600);
}

function goalNoteText() {
  if (goalEditing) return dailyMinutesHint(Number(goalDraft));
  return goalPending !== null ? '保存中…' : goalNote;
}

function goalBlock() {
  const s = latestSummary;
  const goalHours = shownGoalHours();
  const goalSeconds = goalHours * 3600;
  const goalPct = Math.min(
    100,
    Math.round((s.total_seconds / Math.max(1, goalSeconds)) * 1000) / 10,
  );
  const goalPctLabel = goalPct.toFixed(goalPct >= 10 ? 0 : 1);
  const total = formatDuration(s.total_seconds);
  const note = goalNoteText();
  return (
    '<div class="goal-head">' +
    (goalEditing
      ? '<form class="goal-form" novalidate><label class="goal-label">年間目標' +
        '<input type="number" inputmode="numeric" class="goal-input" name="hours" min="1" max="2000" step="1" value="' +
        esc(goalDraft) +
        '" aria-describedby="goal-note"><span>時間</span></label></form>'
      : '<span class="goal-label">年間目標 ' +
        esc(goalHours) +
        '時間' +
        iconButton('edit', '年間目標を変更', { kind: 'quiet goal-edit-toggle' }) +
        '</span>') +
    '<span class="meta goal-total"' +
    (note ? ' hidden' : '') +
    '>' +
    esc(total) +
    '（' +
    esc(goalPctLabel) +
    '%）</span><span class="meta goal-note" id="goal-note" role="status">' +
    esc(note) +
    '</span></div>' +
    (goalFailed !== null && !goalEditing
      ? '<div class="goal-error"><p role="alert">' +
        esc(goalFailed) +
        '時間に変更できませんでした。</p><button type="button" class="goal-retry">もう一度試す</button></div>'
      : '') +
    '<div class="goal-track" role="progressbar" aria-label="年間聴取目標の進捗" aria-valuemin="0" aria-valuemax="' +
    esc(goalSeconds) +
    '" aria-valuenow="' +
    esc(Math.min(s.total_seconds, goalSeconds)) +
    '" aria-valuetext="' +
    esc(total + ' / ' + goalHours + '時間（' + goalPctLabel + '%）') +
    '"><div class="goal-fill" style="width:' +
    esc(goalPct) +
    '%"></div></div>'
  );
}

function replaceHtml(el, html) {
  // Removing a focused field fires blur, which must not count as leaving it.
  rendering = true;
  el.innerHTML = html;
  rendering = false;
}

// Redraws only the goal, so a tap that ends the editing still reaches the button under it.
function renderGoal() {
  const block = stripEl()?.querySelector('.goal-block');
  if (!block) return;
  replaceHtml(block, goalBlock());
  bindGoal(block);
}

function updateGoalNote() {
  const block = stripEl()?.querySelector('.goal-block');
  if (!block) return;
  const text = goalNoteText();
  block.querySelector('.goal-note').textContent = text;
  block.querySelector('.goal-total').hidden = Boolean(text);
}

function showGoalNote(text) {
  clearTimeout(goalNoteTimer);
  goalNote = text;
  updateGoalNote();
  goalNoteTimer = setTimeout(() => {
    goalNote = '';
    updateGoalNote();
  }, GOAL_NOTE_MS);
}

function commitGoal() {
  if (!goalEditing) return;
  const text = stripEl()?.querySelector('.goal-input')?.value ?? goalDraft;
  const hours = Number(text);
  goalEditing = false;
  if (!text || !Number.isInteger(hours) || hours < 1 || hours > 2000) {
    renderGoal();
    showGoalNote('整数1〜2000のみ');
  } else if (hours === shownGoalHours()) {
    renderGoal();
  } else {
    void saveGoal(hours);
  }
}

function saveGoal(hours) {
  const seq = ++goalSaveSeq;
  goalPending = hours;
  goalFailed = null;
  goalNote = '';
  renderGoal();
  // One request at a time, so the last value entered is also the last one stored.
  goalSaves = goalSaves.then(async () => {
    if (seq !== goalSaveSeq) return;
    try {
      const res = await request('progress/goal', { hours });
      latestSummary = { ...latestSummary, annual_goal_seconds: res.annual_goal_seconds };
      if (seq !== goalSaveSeq) return;
      goalPending = null;
      if (!(await refreshProgress())) renderStrip();
      if (seq === goalSaveSeq) showGoalNote('保存しました');
    } catch {
      if (seq !== goalSaveSeq) return;
      goalPending = null;
      goalFailed = hours;
      detailOpen = true;
      renderStrip();
    }
  });
  return goalSaves;
}

function bindGoal(block) {
  const editToggle = block.querySelector('.goal-edit-toggle');
  if (editToggle)
    editToggle.onclick = () => {
      goalEditing = true;
      goalDraft = String(goalFailed ?? shownGoalHours());
      goalFailed = null;
      renderGoal();
      const input = block.querySelector('.goal-input');
      input.focus();
      input.select();
    };
  const retry = block.querySelector('.goal-retry');
  if (retry)
    retry.onclick = () => {
      void saveGoal(goalFailed);
      block.querySelector('.goal-edit-toggle').focus();
    };
  const form = block.querySelector('.goal-form');
  if (!form) return;
  const input = form.hours;
  input.oninput = () => {
    goalDraft = input.value;
    updateGoalNote();
  };
  input.onblur = () => {
    // Switching apps also fires blur, but the field stays active: keep editing.
    if (!rendering && document.activeElement !== input) commitGoal();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    commitGoal();
    block.querySelector('.goal-edit-toggle').focus();
  };
}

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
    if (activeEl.closest('.goal-input')) restoreSelector = '.goal-input';
    else if (activeEl.closest('.goal-retry')) restoreSelector = '.goal-retry';
    else if (activeEl.closest('.goal-edit-toggle')) restoreSelector = '.goal-edit-toggle';
    else if (activeEl.closest('.detail-close')) restoreSelector = '.detail-close';
    else if (activeEl.closest('.progress-trigger')) restoreSelector = '.progress-trigger';
  }
  const liveInput = host.querySelector('.goal-input');
  if (goalEditing && liveInput) goalDraft = liveInput.value;
  const prevScrollEl = host.querySelector('.heatmap-scroll');
  const wasOpen = !host.querySelector('#progress-detail')?.hidden;
  const prevScrollLeft =
    wasOpen && prevScrollEl ? prevScrollEl.scrollLeft : null;
  const s = latestSummary;
  const recent7 = s.days.slice(-7);
  const cols = buildHeatmapColumns(s.days);
  const monthLabels = buildMonthLabels(cols);

  host.hidden = false;
  replaceHtml(
    host,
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
    goalBlock() +
    '</div>' +
    '<div class="heatmap-wrap">' +
    '<div class="heatmap-head"><span>直近1年間</span><span class="heatmap-legend" aria-hidden="true">少' +
    [0, 1, 2, 3, 4]
      .map((lv) => '<span class="grass-cell" data-level="' + lv + '"></span>')
      .join('') +
    '多</span></div>' +
    '<div class="heatmap-scroll" role="img" tabindex="0" aria-label="直近1年間の聴取カレンダー">' +
    '<div class="heatmap-grid">' +
    cols
      .map(
        (col, colIndex) =>
          '<div class="heatmap-col">' +
          '<span class="heatmap-month" aria-hidden="true">' +
          esc(monthLabels[colIndex]) +
          '</span>' +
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
    '</div>' +
    '<div class="detail-foot">' +
    iconButton('close', '閉じる', { kind: 'quiet detail-close' }) +
    '</div>' +
    '</div>' +
    '</div>',
  );

  const trigger = host.querySelector('.progress-trigger');
  const closeBtn = host.querySelector('.detail-close');
  const heatmapScroll = host.querySelector('.heatmap-scroll');
  if (detailOpen && heatmapScroll) {
    heatmapScroll.scrollLeft =
      prevScrollLeft !== null ? prevScrollLeft : heatmapScroll.scrollWidth;
  }
  const toggleDetail = (open) => {
    // Mobile Safari can keep the field focused when a button is tapped, so save here as well.
    commitGoal();
    detailOpen = open;
    renderStrip();
    host.querySelector('.progress-trigger')?.focus();
  };
  trigger.onclick = () => toggleDetail(!detailOpen);
  closeBtn.onclick = () => toggleDetail(false);
  bindGoal(host.querySelector('.goal-block'));

  if (restoreSelector) {
    const target =
      (restoreSelector === '.detail-close' && !detailOpen
        ? host.querySelector('.progress-trigger')
        : host.querySelector(restoreSelector)) || host.querySelector('.progress-trigger');
    target?.focus();
  }
}

function clearCelebrationTimers() {
  clearTimeout(celebrationTimer);
  clearTimeout(celebrationFadeTimer);
  celebrationTimer = null;
  celebrationFadeTimer = null;
}

function dismissCelebration({ restoreFocus = false, immediate = false } = {}) {
  clearCelebrationTimers();
  const layer = celebrationEl();
  if (!layer) return;
  const hadFocus = layer.contains(document.activeElement);
  const finish = () => {
    layer.innerHTML = '';
    if (restoreFocus || hadFocus) {
      const fallback =
        stripEl()?.querySelector('.progress-trigger') ||
        document.querySelector('#app');
      fallback?.focus();
    }
  };
  const card = layer.querySelector('.celebration-card');
  if (immediate || !card) {
    finish();
    return;
  }
  card.classList.add('is-leaving');
  celebrationFadeTimer = setTimeout(finish, CELEBRATION_FADE_MS);
}

function showCelebration(milestone, summary) {
  const layer = celebrationEl();
  if (!layer) return;
  clearCelebrationTimers();
  const titleText =
    typeof milestone.title === 'function'
      ? milestone.title(summary)
      : milestone.title;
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
    esc(titleText) +
    '</strong>' +
    '<p>' +
    esc(milestone.body(summary)) +
    '</p>' +
    '</div>' +
    iconButton('close', '閉じる', { kind: 'quiet celebration-close' }) +
    '</div>';

  const card = layer.querySelector('.celebration-card');
  const scheduleAutoDismiss = () => {
    clearTimeout(celebrationTimer);
    if (
      card.classList.contains('is-leaving') ||
      card.matches(':hover') ||
      card.contains(document.activeElement)
    ) {
      return;
    }
    celebrationTimer = setTimeout(
      () => dismissCelebration({ restoreFocus: false }),
      CELEBRATION_DURATION_MS,
    );
  };
  card.addEventListener('mouseenter', () => clearTimeout(celebrationTimer));
  card.addEventListener('mouseleave', scheduleAutoDismiss);
  card.addEventListener('focusin', () => clearTimeout(celebrationTimer));
  card.addEventListener('focusout', (event) => {
    if (!card.contains(event.relatedTarget)) scheduleAutoDismiss();
  });
  layer.querySelector('.celebration-close').onclick = () => {
    dismissCelebration({ restoreFocus: true, immediate: true });
  };
  scheduleAutoDismiss();
}

export function currentProgress() {
  return latestSummary;
}

export async function refreshProgress() {
  if (!initialized) {
    initialized = true;
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (goalEditing) {
        goalEditing = false;
        renderGoal();
        stripEl()?.querySelector('.goal-edit-toggle')?.focus();
      } else if (detailOpen) {
        detailOpen = false;
        renderStrip();
        stripEl()?.querySelector('.progress-trigger')?.focus();
      }
    });
    // Tapping anywhere outside the field ends the editing, even where the browser keeps the focus.
    document.addEventListener('pointerup', (event) => {
      if (goalEditing && !event.target.closest?.('.goal-form')) commitGoal();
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
