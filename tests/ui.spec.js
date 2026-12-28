import { test, expect } from '@playwright/test';
import { serveWav, silentWav } from './silent-wav.js';

const feed = 'https://example.org/news.xml';
const show = { id: 'bbc', title: '6 Minute English', feed_url: feed };
const episodes = [
  {
    id: 'school',
    title: 'Is technology changing how we learn?',
    description: 'How screens change classroom routines.',
    published: '2026-11-20',
    duration: 402,
  },
  ...Array.from({ length: 349 }, (_, index) => ({
    id: 'archive-' + index,
    title: 'Archive discussion ' + (index + 1),
    description: 'An earlier discussion from the archive.',
    published: '2026-10-15',
    duration: 370,
  })),
  {
    id: 'city',
    title: 'A greener city',
    description: 'A debate about trees in urban streets.',
    published: '2022-01-10',
    duration: 315,
  },
].map((episode) => ({
  ...episode,
  show_id: show.id,
  show_title: show.title,
  audio_url: '/fixture.wav',
  status: 'new',
  error: null,
  play_count: 0,
}));

function buildMockDays(todaySeconds = 0, activePastDays = 0) {
  const days = [];
  const base = Date.parse('2026-12-10T00:00:00Z');
  for (let i = 363; i >= 0; i--) {
    const date = new Date(base - i * 86400000).toISOString().slice(0, 10);
    const seconds = i === 0 ? todaySeconds : i <= activePastDays ? 600 : 0;
    const level =
      seconds <= 0 ? 0 : seconds < 300 ? 1 : seconds < 900 ? 2 : seconds < 1800 ? 3 : 4;
    days.push({ date, seconds, level });
  }
  return days;
}

// Each test starts with its own account and episode state. Unknown API requests fail the test.
async function useLibrary(
  page,
  { registerFails = false, initialProgress = null } = {},
) {
  const shows = [{ ...show }];
  const libraryEpisodes = episodes.map((entry) => ({ ...entry }));
  const progressState = {
    today: '2026-12-10',
    total_seconds: initialProgress?.total_seconds ?? 0,
    today_seconds: initialProgress?.today_seconds ?? 0,
    week_seconds: initialProgress?.week_seconds ?? 0,
    total_plays: initialProgress?.total_plays ?? 0,
    streak_days: initialProgress?.streak_days ?? 0,
    expression_count: initialProgress?.expression_count ?? 0,
    annual_goal_seconds: 150 * 3600,
    days:
      initialProgress?.days ??
      buildMockDays(
        initialProgress?.today_seconds ?? 0,
        initialProgress?.activePastDays ?? 0,
      ),
  };
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path === '/api/progress' && method === 'GET') {
      return route.fulfill({ json: progressState });
    }
    if (path === '/api/progress/goal' && method === 'POST') {
      const { hours } = route.request().postDataJSON() || {};
      progressState.annual_goal_seconds = Number(hours) * 3600;
      return route.fulfill({
        json: { annual_goal_seconds: progressState.annual_goal_seconds },
      });
    }
    if (path === '/api/shows' && method === 'GET') {
      return route.fulfill({
        json: {
          shows,
          suggestions: [
            { title: 'Sample News', url: 'https://example.org/new.xml' },
          ],
        },
      });
    }
    if (path === '/api/shows' && method === 'POST') {
      if (registerFails) {
        registerFails = false;
        return route.fulfill({
          status: 400,
          json: { error: 'RSSを取得できません。URLを確認してください。' },
        });
      }
      const { url } = route.request().postDataJSON();
      expect(url).toBe('https://example.org/new.xml');
      const added = { id: 'news', title: 'Sample News', feed_url: url };
      shows.push(added);
      return route.fulfill({ json: { id: added.id } });
    }
    const current = shows.find((entry) => path === '/api/shows/' + entry.id);
    if (current && method === 'GET') {
      return route.fulfill({
        json: {
          show: current,
          episodes: current.id === show.id ? libraryEpisodes : [],
        },
      });
    }
    const selected = libraryEpisodes.find(
      (entry) => path === '/api/episodes/' + entry.id,
    );
    if (selected && method === 'GET') {
      return route.fulfill({
        json: { episode: selected, primer: null, segments: [] },
      });
    }
    const played = libraryEpisodes.find(
      (entry) => path === '/api/episodes/' + entry.id + '/played',
    );
    if (played && method === 'POST') {
      const body = route.request().postDataJSON() || {};
      const completed = body.completed !== false;
      const added = Math.max(0, Math.round(Number(body.listened_sec || 0)));
      if (completed) {
        played.play_count += 1;
        progressState.total_plays += 1;
      }
      if (added > 0) {
        progressState.total_seconds += added;
        progressState.today_seconds += added;
        progressState.week_seconds += added;
        const todayCell = progressState.days.at(-1);
        todayCell.seconds += added;
        todayCell.level =
          todayCell.seconds < 300 ? 1 : todayCell.seconds < 900 ? 2 : todayCell.seconds < 1800 ? 3 : 4;
        if (progressState.streak_days === 0) progressState.streak_days = 1;
      }
      return route.fulfill({ json: { play_count: played.play_count } });
    }
    throw new Error('Unexpected API request: ' + method + ' ' + path);
  });
}

async function fitsViewport(page) {
  const dimensions = await page.evaluate(() => ({
    pageWidth: document.documentElement.scrollWidth,
    screenWidth: document.documentElement.clientWidth,
  }));
  expect(dimensions.pageWidth).toBeLessThanOrEqual(dimensions.screenWidth + 1);
}

test.describe('Phase 1 · choosing an episode', () => {
  test('recognize an available primer while browsing and searching a mixed list', async ({ page }) => {
    await useEpisode(page, 'ready');
    const mixed = ['ready', 'working', 'failed', 'new'].map((status, i) => ({
      ...episodes[i], status, published: null, duration: null,
    }));
    await page.route('**/api/shows/bbc', route => route.fulfill({ json: { show, episodes: mixed } }));
    await page.goto('/');
    await page.getByRole('link', { name: /6 Minute English/ }).click();
    const badge = page.getByText('予習あり', { exact: true });
    const ready = page.getByRole('link', { name: /Is technology.*予習あり/ });
    await expect(badge).toHaveCount(1);
    await expect(ready).toBeVisible();
    await page.getByRole('searchbox').fill('Archive');
    await expect(badge).toHaveCount(0);
    await page.getByRole('searchbox').fill('');
    await ready.focus();
    await ready.press('Enter');
    await expect(page.getByText(primer.summary_ja)).toBeVisible();
  });

  test('browse past episodes, search by English title and clear the search', async ({
    page,
  }) => {
    await useLibrary(page);
    await page.goto('/');
    await page.getByRole('link', { name: /6 Minute English/ }).click();
    await expect(
      page.getByRole('link', { name: /Is technology/ }),
    ).toBeVisible();
    const search = page.getByRole('searchbox');
    await search.fill('GREENER');
    await expect(
      page.getByRole('link', { name: /A greener city/ }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: /Is technology/ })).toHaveCount(
      0,
    );
    await search.fill('nothing matches');
    await expect(
      page.getByRole('link', { name: /A greener city/ }),
    ).toHaveCount(0);
    await search.fill('');
    await expect(
      page.getByRole('link', { name: /Is technology/ }),
    ).toBeVisible();
    await fitsViewport(page);
  });

  test('correct and retry a failed RSS registration', async ({ page }) => {
    await useLibrary(page, { registerFails: true });
    await page.goto('/');
    await page.getByRole('button', { name: '番組を追加' }).click();
    const input = page.locator('input[type=url]');
    await input.fill('https://example.org/missing.xml');
    await page.getByRole('button', { name: '登録する' }).click();
    await expect(page.getByText(/URLを確認してください/)).toBeVisible();
    await expect(input).toHaveValue('https://example.org/missing.xml');
    await input.fill('https://example.org/new.xml');
    await page.getByRole('button', { name: '登録する' }).click();
    await expect(
      page.getByRole('heading', { name: 'Sample News' }),
    ).toBeVisible();
    await fitsViewport(page);
  });

  test('return from an older episode to the expanded list', async ({
    page,
  }) => {
    await useLibrary(page);
    await page.goto('/#/shows/bbc');
    const older = page.getByRole('link', { name: /Archive discussion 55\b/ });
    await expect(older).toHaveCount(0);
    await page.getByRole('button', { name: 'さらに表示' }).click();
    await older.click();
    await expect(
      page.getByRole('heading', { name: 'Archive discussion 55' }),
    ).toBeVisible();
    await page.goBack();
    await expect(older).toBeVisible();
  });

  test('filter episode list to ready episodes alone or with search and preserve state on back', async ({
    page,
  }) => {
    await useEpisode(page, 'ready');
    const mixed = [
      { ...episodes[0], status: 'ready' },
      { ...episodes[1], status: 'ready' },
      { ...episodes[2], title: 'Archive pending talk', status: 'working' },
      { ...episodes[3], title: 'Archive failed talk', status: 'failed' },
      { ...episodes[4], title: 'New city walk', status: 'new' },
    ];
    await page.route('**/api/shows/bbc', (route) =>
      route.fulfill({ json: { show, episodes: mixed } }),
    );
    await page.goto('/#/shows/bbc');
    const toggle = page.getByRole('button', { name: '予習ありのみ' });
    const search = page.getByRole('searchbox');
    const rows = page.locator('.episode-list .list-row');

    expect((await toggle.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(rows).toHaveCount(5);

    // Enable ready-only filter via keyboard Space.
    await toggle.focus();
    await toggle.press('Space');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(rows).toHaveCount(2);
    await expect(page.getByRole('link', { name: /Is technology/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /Archive discussion 1/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /Archive pending talk/ })).toHaveCount(0);

    // Combine with title search.
    await search.fill('Archive');
    await expect(rows).toHaveCount(1);
    await expect(page.getByRole('link', { name: /Archive discussion 1/ })).toBeVisible();

    // Open an episode and return: both search term and filter state remain.
    await page.getByRole('link', { name: /Archive discussion 1/ }).click();
    await expect(page.getByRole('heading', { name: 'Archive discussion 1' })).toBeVisible();
    await page.goBack();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(search).toHaveValue('Archive');
    await expect(rows).toHaveCount(1);

    // Clear filter while keeping search term.
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(search).toHaveValue('Archive');
    await expect(rows).toHaveCount(3);

    // Filter matching zero ready episodes shows empty message, then toggling back restores matches.
    await search.fill('New city');
    await toggle.click();
    await expect(page.getByText('該当するエピソードがありません。')).toBeVisible();
    await toggle.click();
    await expect(rows).toHaveCount(1);

    // Narrow viewports fit without horizontal overflow.
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 664 });
      await fitsViewport(page);
    }
  });
});

const segments = [
  { start: 0, end: 10, text: 'This is an introduction.' },
  { start: 10, end: 22, text: 'We have a disruption at school.' },
  { start: 22, end: 25, text: 'A blanket ban is discussed.' },
  { start: 25, end: 28, text: 'They shared the assessment.' },
  { start: 28, end: 32, text: 'It was an achievement.' },
  { start: 32, end: 38, text: 'It has a learning curve.' },
  { start: 38, end: 45, text: 'They reached a consensus.' },
];
const primer = {
  summary_ja: '学校で使うデジタル機器と学び方の変化をたどります。',
  background_ja: 'PISAは国際的な学習到達度調査です。',
  outline: [
    { start_sec: 0, title_ja: '学校での変化', title_en: 'At school' },
    { start_sec: 22, title_ja: '授業と家庭の違い', title_en: 'At home' },
  ],
  vocabulary: [
    {
      term: 'disruption',
      meaning_ja: '混乱',
      example_en: segments[1].text,
      start_sec: 10,
    },
    {
      term: 'blanket ban',
      meaning_ja: '一律禁止',
      example_en: segments[2].text,
      start_sec: 22,
    },
    {
      term: 'assessment',
      meaning_ja: '評価',
      example_en: segments[3].text,
      start_sec: segments[3].start,
    },
    {
      term: 'achievement',
      meaning_ja: '成果',
      example_en: segments[4].text,
      start_sec: segments[4].start,
    },
    {
      term: 'learning curve',
      meaning_ja: '習熟の過程',
      example_en: segments[5].text,
      start_sec: segments[5].start,
    },
    {
      term: 'consensus',
      meaning_ja: '合意',
      example_en: segments[6].text,
      start_sec: segments[6].start,
    },
  ],
};

async function useEpisode(page, initialState, transcript = segments) {
  await useLibrary(page);
  let state = initialState;
  let submitted = 0;
  await page.route('**/api/episodes/school*', async (route) => {
    if (route.request().method() !== 'GET')
      throw new Error('Expected episode lookup');
    await route.fulfill({
      json: {
        episode: {
          ...episodes[0],
          audio_url: state === 'ready' ? '/api/episodes/school/audio' : episodes[0].audio_url,
          status: state,
          error: state === 'failed' ? '生成に失敗しました' : null,
        },
        primer: state === 'ready' ? primer : null,
        segments: state === 'ready' ? transcript : [],
      },
    });
  });
  await page.route('**/api/episodes/school/prepare', async (route) => {
    expect(route.request().method()).toBe('POST');
    submitted++;
    state = 'working';
    await route.fulfill({ status: 202, json: { status: state } });
  });
  return {
    setState(next) {
      state = next;
    },
    count: () => submitted,
  };
}

test.describe('Phase 2 · preparing to listen', () => {
  test('start once, recover after a failure and return to completed material', async ({
    page,
  }) => {
    const job = await useEpisode(page, 'new');
    await page.goto('/#/episodes/school');
    await page.getByRole('button', { name: '予習を作る' }).click();
    await expect.poll(job.count).toBe(1);
    await expect(page.getByRole('button', { name: '予習を作る' })).toHaveCount(
      0,
    );
    job.setState('failed');
    await page.reload();
    await page.getByRole('button', { name: 'もう一度試す' }).click();
    await expect.poll(job.count).toBe(2);
    job.setState('ready');
    await expect(page.getByText(primer.summary_ja)).toBeVisible({
      timeout: 15000,
    });
    await page.reload();
    await expect(page.getByText(primer.summary_ja)).toBeVisible();
    expect(job.count()).toBe(2);
    await fitsViewport(page);
  });

  test('read the topic, flow and first vocabulary, then open optional material', async ({
    page,
  }) => {
    await useEpisode(page, 'ready');
    await page.goto('/#/episodes/school');
    const summary = page.getByText(primer.summary_ja, { exact: true });
    const firstChapter = page
      .getByRole('listitem')
      .filter({ hasText: primer.outline[0].title_ja });
    const firstTerm = page.getByText(primer.vocabulary[0].term, {
      exact: true,
    });
    await expect(summary).toBeVisible();
    await expect(firstChapter).toBeVisible();
    await expect(firstTerm).toBeVisible();
    const [topic, chapter, term] = await Promise.all(
      [summary, firstChapter, firstTerm].map((entry) => entry.boundingBox()),
    );
    expect(chapter.y).toBeGreaterThan(topic.y);
    expect(term.y).toBeGreaterThan(chapter.y);
    const extra = page.getByText('consensus', { exact: true });
    await expect(extra).toBeHidden();
    await page.getByText('ほかの英語表現', { exact: true }).click();
    await expect(extra).toBeVisible();
    await fitsViewport(page);
  });

  test('keep the playback action focused while checking generation progress', async ({
    page,
  }) => {
    await useEpisode(page, 'working');
    await page.goto('/#/episodes/school');
    const play = page.getByRole('button', { name: 'そのまま聴く' });
    await play.focus();
    const gate = Promise.withResolvers();
    const pending = Promise.withResolvers();
    await page.route('**/api/episodes/school', async (route) => {
      pending.resolve();
      await gate.promise;
      await route.fallback();
    });
    await pending.promise;
    try {
      await expect(play).toBeFocused({ timeout: 500 });
    } finally {
      gate.resolve();
    }
    await expect(play).toBeFocused();
  });
});

// A real, seekable mono PCM fixture exercises play, pause and seeking in both browser engines.
async function useAudio(page) {
  await page.route(
    /\/(?:fixture\.wav|api\/episodes\/school\/audio)$/,
    serveWav(silentWav(45)),
  );
}
test.describe('Phase 3 · listening to an episode', () => {
  test('receive new study material while playback continues', async ({
    page,
  }) => {
    const job = await useEpisode(page, 'working');
    await useAudio(page);
    await page.goto('/#/episodes/school');
    await page.getByRole('button', { name: 'そのまま聴く' }).click();
    const media = page.locator('#media');
    await expect
      .poll(() => media.evaluate((m) => !m.paused && m.currentTime > 0))
      .toBe(true);
    await expect(page.getByText('文字起こし', { exact: true })).toHaveCount(0);
    await expect(page.getByText('今の話題')).toBeHidden();
    await page.waitForURL('**/#/play/school');
    await expect(page.getByRole('button', { name: '一時停止' })).toBeVisible();
    job.setState('ready');
    await expect(page.getByText('文字起こし', { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator('#chapter')).toBeVisible();
    await expect
      .poll(() => media.evaluate((m) => !m.paused && m.currentTime > 1))
      .toBe(true);
  });

  test('play, pause, change speed and find a vocabulary occurrence in the transcript', async ({
    page,
  }) => {
    await useEpisode(page, 'ready');
    await useAudio(page);
    await page.goto('/#/episodes/school');
    await page.getByText('再生する', { exact: true }).click();
    const media = page.locator('#media');
    await expect
      .poll(() => media.evaluate((m) => !m.paused && m.currentTime > 0))
      .toBe(true);
    await page.getByRole('button', { name: '一時停止' }).click();
    await expect.poll(() => media.evaluate((m) => m.paused)).toBe(true);
    const topic = page.locator('#chapter');
    await expect(topic.getByRole('term')).toHaveText('今の話題');
    await expect(topic.getByRole('definition')).toHaveText(primer.outline[0].title_ja);
    await expect(
      page.getByText(segments[2].text, { exact: true }),
    ).toBeHidden();
    await page.getByText('文字起こし', { exact: true }).click();
    await expect(
      page.getByText(segments[2].text, { exact: true }),
    ).toBeVisible();
    const speed = page.getByRole('combobox', { name: '再生速度' });
    const speedBox = await speed.boundingBox();
    expect(Math.min(speedBox.width, speedBox.height)).toBeGreaterThanOrEqual(44);
    await speed.selectOption('0.8');
    await expect.poll(() => media.evaluate((m) => m.playbackRate)).toBe(0.8);
    await page.locator('.vocab-list').getByRole('button', { name: /blanket ban/ }).click();
    await expect
      .poll(() => media.evaluate((m) => m.currentTime))
      .toBeGreaterThanOrEqual(21.8);
    await expect(topic.getByRole('definition')).toHaveText(primer.outline[1].title_ja);
    await expect(page.locator('[aria-current="time"]')).toContainText(
      segments[2].text,
    );
    await page.getByRole('button', { name: /10秒戻/ }).click();
    await expect
      .poll(() => media.evaluate((m) => m.currentTime))
      .toBeLessThan(15);
    await expect(topic.getByRole('definition')).toHaveText(primer.outline[0].title_ja);
    await page.getByRole('button', { name: /10秒進/ }).click();
    await expect
      .poll(() => media.evaluate((m) => m.currentTime))
      .toBeGreaterThan(21.8);
    await fitsViewport(page);
    await page
      .getByRole('link', { name: 'エピソードに戻る', exact: false })
      .click();
    await expect(page.getByText(primer.summary_ja)).toBeVisible();
    await expect.poll(() => media.evaluate((m) => !m.paused)).toBe(true);
    await page.getByRole('link', { name: /プレーヤーに戻る/ }).click();
    await expect(page.getByRole('button', { name: '一時停止' })).toBeVisible();
    await expect
      .poll(() => media.evaluate((m) => m.currentTime))
      .toBeGreaterThan(21.8);
  });
});

test('rapid taps on playback controls never count as a double-tap zoom, while pinch zoom stays available', async ({ page }) => {
  await useEpisode(page, 'ready');
  await page.goto('/#/play/school');
  await page.getByText('文字起こし', { exact: true }).click();
  // Emulators do not perform Safari's double-tap zoom, so check the rule that turns it off.
  // WebKit applies it when the tapped element or any of its ancestors has it.
  const ignoresDoubleTap = (el) => {
    for (let node = el; node; node = node.parentElement)
      if (getComputedStyle(node).touchAction === 'manipulation') return true;
    return false;
  };
  const targets = page.locator('button:visible, summary:visible, select:visible');
  expect(await targets.count()).toBeGreaterThan(5);
  for (const target of await targets.all())
    expect(await target.evaluate(ignoresDoubleTap), await target.evaluate(el => el.outerHTML)).toBe(true);

  // A thumb can also land in the gap between two controls.
  const controls = page.getByRole('group', { name: '再生操作' });
  expect(await controls.evaluate(ignoresDoubleTap)).toBe(true);

  // Text can still be enlarged by double-tapping, and the page by pinching.
  expect(await page.getByRole('heading', { level: 1 }).evaluate(ignoresDoubleTap)).toBe(false);
  await expect(page.locator('meta[name="viewport"]')).not.toHaveAttribute(
    'content',
    /user-scalable|maximum-scale/,
  );
});

test('standard controls are named icons that stay large enough and on one line on narrow phones', async ({ page }) => {
  await useEpisode(page, 'ready');
  await useAudio(page);
  await page.goto('/#/play/school');
  await page.locator('.progress-trigger').click();
  const control = (name) => page.getByRole('button', { name, exact: true });
  const names = ['10秒戻る', '再生', '10秒進む', '最初に戻る', '年間目標を変更', '閉じる'];
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 664 });
    for (const name of names) {
      await expect(control(name)).toHaveClass(/icon-button/);
      await expect(control(name).locator('svg')).toBeVisible();
      const box = await control(name).boundingBox();
      expect(box.width, name).toBeGreaterThanOrEqual(44);
      expect(box.height, name).toBeGreaterThanOrEqual(44);
    }
    // One symmetrical row holds every playback control, with play in the centre.
    const row = await page.locator('.controls > *').evaluateAll((items) => items.map((el) => {
      const { left, right, width, height, top } = el.getBoundingClientRect();
      return { name: el.ariaLabel, middle: (left + right) / 2, width, height, top };
    }));
    expect(row.map(({ name }) => name)).toEqual(['最初に戻る', '10秒戻る', '再生', '10秒進む', '再生速度']);
    expect(new Set(row.map(({ top }) => Math.round(top))).size).toBe(1);
    for (const { name, width: w, height: h } of row) expect(Math.min(w, h), name).toBeGreaterThanOrEqual(44);
    expect(Math.abs(row[0].width - row[4].width)).toBeLessThan(1);
    const card = await page.locator('.player').boundingBox();
    expect(Math.abs(row[2].middle - (card.x + card.width / 2))).toBeLessThan(1);
    // A long episode or enlarged text must not make the time and count overlap or push anything out of the card.
    // With text doubled, the last controls may move to a second row, but the speed stays readable.
    for (const fontSize of ['100%', '200%']) {
      const { texts, inner, controls, speedFits } = await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
        const texts = [['#progress', '1:02:03 / 1:10:00'], ['#episode-plays', 'この回 128回再生']].map(([id, text]) => {
          const el = document.querySelector(id);
          el.textContent = text;
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getBoundingClientRect().toJSON();
        });
        const box = (el) => el.getBoundingClientRect().toJSON();
        return {
          texts,
          inner: box(document.querySelector('.player')),
          speedFits: (() => {
            const select = document.querySelector('#speed');
            const context = document.createElement('canvas').getContext('2d');
            const { fontWeight, fontSize: px, fontFamily, paddingLeft, paddingRight } = getComputedStyle(select);
            context.font = [fontWeight, px, fontFamily].join(' ');
            return context.measureText(select.selectedOptions[0].text).width <=
              select.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
          })(),
          controls: [...document.querySelectorAll('.controls > *')].map(box),
        };
      }, fontSize);
      expect(speedFits).toBe(true);
      const [time, plays] = texts;
      expect(time.right + 4 <= plays.left || time.bottom <= plays.top + 1).toBe(true);
      for (const box of [...texts, ...controls]) {
        expect(box.left).toBeGreaterThanOrEqual(inner.left);
        expect(box.right).toBeLessThanOrEqual(inner.right);
      }
      for (const box of controls) expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await fitsViewport(page);
  }
  // Actions specific to this app keep their words.
  await expect(page.getByRole('link', { name: '表現の復習' })).toHaveText('表現の復習');

  const toggle = page.locator('#toggle');
  const playIcon = await toggle.innerHTML();
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAccessibleName('一時停止');
  expect(await toggle.innerHTML()).not.toBe(playIcon);
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAccessibleName('再生');
  expect(await toggle.innerHTML()).toBe(playIcon);
});

test('a long opening line leaves reading room for the next line and access to expressions on iPhone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  const captions = [
    { ...segments[0], text: 'When the school decided to grow vegetables in the old playground, the teachers asked everyone in the neighbourhood to bring something they could share, and within a few weeks there were enough seeds, tools and willing hands to turn an empty patch of ground into a garden that the whole community could enjoy.' },
    ...segments.slice(1),
  ];
  await useEpisode(page, 'ready', captions);
  await page.goto('/#/play/school');
  await page.getByText('文字起こし', { exact: true }).click();
  const pane = page.getByRole('list', { name: '時刻付きの文字起こし' });
  for (const row of [pane.getByRole('listitem').nth(0), pane.getByRole('listitem').nth(1)])
    await expect(row).toBeInViewport({ ratio: 0.99 });
  await expect(page.getByRole('button', { name: '10秒進む' })).toBeInViewport({ ratio: 0.99 });
  await expect(page.getByRole('heading', { name: '英語表現' })).toBeInViewport({ ratio: 0.99 });
  expect(await pane.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollTop === 0)).toBe(true);

  await page.getByText('文字起こし', { exact: true }).click();
  await page.setViewportSize({ width: 844, height: 390 });
  await page.getByText('文字起こし', { exact: true }).click();
  const back = page.getByRole('button', { name: '10秒戻る' });
  await expect(back).toBeInViewport({ ratio: 0.99 });
  const paneBox = await pane.boundingBox();
  const backBox = await back.boundingBox();
  expect(paneBox.y + paneBox.height).toBeLessThanOrEqual(backBox.y);
});

test('follow the active transcript inside its pane and keep transport controls within reach', async ({ page }) => {
  const captions = Array.from({ length: 45 }, (_, i) => ({
    start: i, end: i + 1, text: 'Line ' + i + '. A conversation about working in the city.',
  }));
  await useEpisode(page, 'ready', captions);
  await useAudio(page);
  await page.goto('/#/episodes/school');
  await page.getByRole('button', { name: '再生する' }).click();
  const media = page.locator('#media');
  const transcript = page.locator('#transcript');
  const list = transcript.getByRole('list');
  const toggle = page.locator('#toggle');
  const rewind = page.getByRole('button', { name: '10秒戻る' });
  const forward = page.getByRole('button', { name: '10秒進む' });
  const restart = page.getByRole('button', { name: '最初に戻る' });
  const position = () => media.evaluate(m => m.currentTime);
  await expect(toggle).toHaveAccessibleName('一時停止');
  await toggle.click();
  await restart.click();
  await rewind.click();
  await expect.poll(position).toBe(0);
  await forward.click();
  await forward.click();
  await expect.poll(position).toBe(20);
  await expect(toggle).toHaveAccessibleName('再生');
  await transcript.locator('summary').click();
  const activeLineVisible = () => list.evaluate(pane => {
    const line = pane.querySelector('[aria-current="time"]')?.getBoundingClientRect();
    const rect = pane.getBoundingClientRect();
    return line && line.top >= rect.top - 1 && line.bottom <= rect.bottom + 1;
  });
  await expect.poll(activeLineVisible).toBe(true);
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  for (const control of [restart, rewind, toggle, forward, page.getByRole('combobox', { name: '再生速度' })]) await expect(control).toBeInViewport();

  await list.evaluate(el => { el.scrollTop = 0; });
  await expect.poll(activeLineVisible).toBe(false); // Paused reading stays where the listener scrolls.
  await toggle.click();
  await expect.poll(activeLineVisible).toBe(true);
  // Move the text away from the active line. The next natural segment change should follow it.
  await list.evaluate(el => { el.scrollTop = 0; });
  const outerScroll = await page.evaluate(() => window.scrollY);
  await expect.poll(activeLineVisible).toBe(true);
  expect(await page.evaluate(() => window.scrollY)).toBe(outerScroll);
  // Tapping a native button does not assign keyboard focus in all Safari configurations.
  expect(await list.evaluate(el => el.contains(document.activeElement))).toBe(false);
  await restart.click();
  await expect.poll(position).toBeLessThan(2);
  await expect(toggle).toHaveAccessibleName('一時停止');
  await expect.poll(activeLineVisible).toBe(true);

  await transcript.locator('summary').click();
  await media.evaluate(m => { m.currentTime = 43; });
  await forward.click();
  await expect.poll(position).toBe(45);
  await expect(toggle).toHaveAccessibleName('再生');
  await toggle.click();
  await expect.poll(position).toBeLessThan(2);
  await expect(toggle).toHaveAccessibleName('一時停止');
  await toggle.click();
  await restart.click();
  await expect.poll(position).toBe(0);
  await expect(toggle).toHaveAccessibleName('再生');
  await expect(list).toBeHidden();
});

test('media session seeks ten seconds in either direction away from the player', async ({ page }) => {
  await page.addInitScript(() => {
    window.mediaActions = {};
    Object.defineProperty(navigator, 'mediaSession', {
      value: { setActionHandler(name, action) { window.mediaActions[name] = action; } },
    });
  });
  await useEpisode(page, 'ready');
  await useAudio(page);
  await page.goto('/#/episodes/school');
  await page.getByRole('button', { name: '再生する' }).click();
  await page.getByRole('button', { name: '一時停止' }).click();
  await page.getByRole('link', { name: /エピソードに戻る/ }).click();
  const media = page.locator('#media');
  await media.evaluate(m => { m.currentTime = 15; });
  await page.evaluate(() => window.mediaActions.seekforward());
  await expect.poll(() => media.evaluate(m => m.currentTime)).toBe(25);
  await page.evaluate(() => window.mediaActions.seekbackward());
  await expect.poll(() => media.evaluate(m => m.currentTime)).toBe(15);
  expect(await media.evaluate(m => m.paused)).toBe(true);
});

test('Phase 4 · open the PWA with an empty library at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.route('**/api/shows', (route) => route.fulfill({ json: {
    shows: [],
    suggestions: [{ title: '6 Minute English', url: feed }],
  } }));
  await page.goto('/');
  const manifestLink = page.locator('link[rel=manifest]');
  await expect(manifestLink).toHaveAttribute('crossorigin', 'use-credentials');
  const response = await page.request.get(await manifestLink.getAttribute('href'));
  expect(response.ok()).toBe(true);
  const manifest = await response.json();
  expect(manifest.display).toBe('standalone');
  expect(manifest.scope).toBe('/');
  const touchIcon = await page.locator('link[rel=apple-touch-icon]').getAttribute('href');
  const icons = [
    ...manifest.icons,
    { src: touchIcon, sizes: '180x180' },
  ];
  for (const { src, sizes } of icons) {
    const dimensions = await page.evaluate(async (path) => {
      const icon = new Image();
      icon.src = path;
      await icon.decode();
      return icon.naturalWidth + 'x' + icon.naturalHeight;
    }, src);
    expect(dimensions).toBe(sizes);
  }
  await page.goto(manifest.start_url);
  await expect(page.getByRole('heading', { name: '番組ライブラリ' })).toBeVisible();
  await expect(page.getByRole('button', { name: '6 Minute English' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'RSSフィードのURL' })).toBeVisible();
  await fitsViewport(page);
});

test('open review from all screens, including a scrolled list and a playing episode', async ({ page }) => {
  await useEpisode(page, 'ready');
  await useAudio(page);
  await page.route('**/api/review?*', route => route.fulfill({ json: { episodes: [], next: null } }));
  const review = page.getByRole('navigation', { name: 'メインナビゲーション' })
    .getByRole('link', { name: '表現の復習' });
  for (const path of ['/', '/#/shows/bbc', '/#/episodes/school']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    if (path.includes('shows')) {
      await page.getByRole('button', { name: 'さらに表示' }).scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
    }
    await expect(review).toBeInViewport();
    await review.click();
    await expect(page.getByRole('heading', { name: '表現の復習' })).toBeVisible();
    await expect(review).toHaveAttribute('aria-current', 'location');
    await page.goBack();
    await expect(review).not.toHaveAttribute('aria-current', 'location');
  }
  await page.getByRole('button', { name: '再生する' }).click();
  const media = page.locator('#media');
  await expect.poll(() => media.evaluate(m => m.currentTime)).toBeGreaterThan(0);
  await review.click();
  await expect(page.getByRole('heading', { name: '表現の復習' })).toBeVisible();
  expect(await media.evaluate(m => m.paused)).toBe(false);
  await page.getByRole('link', { name: /プレーヤーに戻る/ }).click();
  await expect(page.getByRole('button', { name: '一時停止' })).toBeVisible();
  await fitsViewport(page);
});

test('search one alphabetical index across batches, expand sources and return to filtered results', async ({ page }) => {
  await useEpisode(page, 'ready');
  const first = { id: 'city', title: 'A greener city', show_title: 'Garden Notes',
    expressions: [{ term: 'zebra', meaning_ja: 'シマウマ' }, { term: 'plant', meaning_ja: '植える' }] };
  const next = { id: 'school', title: episodes[0].title, show_title: show.title,
    expressions: [{ term: 'Plant', meaning_ja: '植物' }, { term: 'acorn', meaning_ja: 'どんぐり' }] };
  await page.route('**/api/review?*', route => route.fulfill({ json:
    new URL(route.request().url()).searchParams.get('after') === ''
      ? { episodes: [first], next: 'cursor' } : { episodes: [next], next: null }
  }));
  await page.goto('/');
  await page.getByRole('link', { name: '表現の復習' }).click();
  const terms = page.locator('.review-index strong');
  await expect(terms).toHaveText(['acorn', 'plant', 'zebra']);
  const search = page.getByRole('searchbox', { name: '表現を検索' });
  await search.fill('植物');
  await expect(terms).toHaveText(['plant']);
  await search.fill('  pLaN ');
  await expect(terms).toHaveText(['plant']);
  await page.locator('.expression-sources summary').click();
  for (const title of [first.title, next.title]) await expect(page.locator('.source-list a').filter({ hasText: title })).toBeVisible();
  await fitsViewport(page);
  await page.locator('.source-list a').filter({ hasText: next.title }).click();
  await expect(page.getByText(primer.summary_ja)).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: /表現の復習/ }).click();
  await expect(search).toHaveValue('  pLaN ');
  await expect(page.locator('.source-list a').filter({ hasText: next.title })).toBeVisible();
  await search.fill('no matching phrase');
  await expect(page.getByText('一致する表現がありません。')).toBeVisible();
  await search.fill('');
  await expect(terms).toHaveText(['acorn', 'plant', 'zebra']);
});

test('return to a source below the first forty results in a filtered list', async ({ page }) => {
  await useEpisode(page, 'ready');
  const expressions = Array.from({ length: 45 }, (_, index) => ({
    term: 'word ' + String(index).padStart(2, '0'), meaning_ja: '単語',
  }));
  await page.route('**/api/review?*', route => route.fulfill({ json: {
    episodes: [{ ...episodes[0], expressions }], next: null,
  } }));
  await page.goto('/#/review/2');
  const search = page.getByRole('searchbox');
  await search.fill('word');
  await page.getByRole('button', { name: 'さらに表示' }).click();
  const row = page.locator('.expression-row').filter({ has: page.getByText('word 44', { exact: true }) });
  await row.locator('summary').click();
  await row.getByRole('link').click();
  await expect(page.getByText(primer.summary_ja)).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue('word');
  await expect(row.getByRole('link')).toBeFocused();
  await expect(row.getByRole('link')).toBeInViewport();
});

test('review can recover from a connection error and explains an empty collection', async ({ page }) => {
  let fails = true;
  await page.route('**/api/review?*', route => {
    if (fails) {
      fails = false;
      return route.fulfill({ status: 503, json: { error: '接続を確認してください。' } });
    }
    return route.fulfill({ json: { episodes: [], next: null } });
  });
  await page.goto('/#/review');
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: '再読み込み' }).click();
  await expect(page.getByText(/回を選んで予習を作ると/)).toBeVisible();
  await expect(page.getByRole('link', { name: /番組ライブラリ/ })).toBeVisible();
});

async function stubSpeech(page) {
  await page.addInitScript(() => {
    window.pronunciations = [];
    window.cancellations = 0;
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      value: class { constructor(text) { this.text = text; } },
    });
    Object.defineProperty(window, 'speechSynthesis', { value: {
      speak(utterance) { window.pronunciations.push(utterance); },
      cancel() { window.cancellations++; },
    } });
  });
}

test('speak individual primer expressions, replace speech and keep examples independent', async ({ page }) => {
  await stubSpeech(page);
  await useEpisode(page, 'ready');
  await page.goto('/#/episodes/school');
  const speaker = term => page.getByRole('button', { name: term + ' の発音を聞く' });
  await speaker('disruption').click();
  await speaker('blanket ban').press('Enter');
  await expect(page.getByText(segments[2].text, { exact: true })).toBeHidden();
  const spoken = () => page.evaluate(() => window.pronunciations.map(u => [u.text, u.lang]));
  expect(await spoken()).toEqual([['disruption', 'en-US'], ['blanket ban', 'en-US']]);
  await page.evaluate(() => window.pronunciations[0].onend());
  await expect(speaker('blanket ban')).toHaveClass(/speaking/);
  await page.getByText('blanket ban', { exact: true }).click();
  await expect(page.getByText(segments[2].text, { exact: true })).toBeVisible();
  await page.getByText('ほかの英語表現', { exact: true }).click();
  await speaker('consensus').click();
  await page.evaluate(() => window.pronunciations.at(-1).onerror({ error: 'voice-unavailable' }));
  await expect(page.getByText(/発音を再生できませんでした/)).toBeVisible();
  await speaker('consensus').click();
  await page.getByRole('link', { name: /Primer English 番組一覧/ }).click();
  await expect(page.getByRole('heading', { name: '番組ライブラリ' })).toBeVisible();
  expect(await page.evaluate(() => window.cancellations)).toBe(3);
});

test('review pronunciation pauses a playing podcast in place and leaves the source link intact', async ({ page }) => {
  await stubSpeech(page);
  await useEpisode(page, 'ready');
  await useAudio(page);
  await page.route('**/api/review?*', route => route.fulfill({ json: {
    episodes: [{ ...episodes[0], expressions: [{ term: 'blanket ban', meaning_ja: '一律禁止' }] }],
    next: null,
  } }));
  await page.goto('/#/episodes/school');
  await page.getByRole('button', { name: '再生する' }).click();
  const media = page.locator('#media');
  await page.getByRole('button', { name: '10秒進む' }).click();
  await expect.poll(() => media.evaluate(m => m.currentTime)).toBeGreaterThan(10.3);
  await page.getByRole('link', { name: /Primer English 番組一覧/ }).click();
  await page.getByRole('link', { name: '表現の復習', exact: true }).click();
  // Wait for the media engine to record the final played range.
  await media.evaluate(m => {
    window.pauseSettled = new Promise(resolve => m.addEventListener('pause', () => resolve(), { once: true }));
  });
  await page.getByRole('button', { name: 'blanket ban の発音を聞く' }).click();
  await page.evaluate(() => window.pauseSettled);
  await expect(page.getByText('Podcastを一時停止しました。')).toBeVisible();
  // WebKit's paused clock can round back to the previous second even without
  // navigation. The end of the played range retains the precise stop time.
  const playedUntil = () => media.evaluate(m => m.played.end(m.played.length - 1));
  const position = await playedUntil();
  expect(position).toBeGreaterThan(10);
  expect(await media.evaluate(m => m.paused)).toBe(true);
  expect(await page.evaluate(() => window.pronunciations[0].text)).toBe('blanket ban');
  await page.locator('.expression-sources summary').click();
  await page.locator('.source-list a').filter({ hasText: episodes[0].title }).click();
  await expect(page.getByText(primer.summary_ja)).toBeVisible();
  expect(await playedUntil()).toBe(position);
  expect(Math.abs(await media.evaluate(m => m.currentTime) - position)).toBeLessThan(1);
});

test('reading a primer and opening examples still work without a speech engine', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'speechSynthesis', { value: undefined }));
  await useEpisode(page, 'ready');
  await page.goto('/#/episodes/school');
  await page.getByRole('button', { name: 'blanket ban の発音を聞く' }).click();
  await expect(page.getByText(/このブラウザでは英語の読み上げを利用できません/)).toBeVisible();
  await page.getByText('blanket ban', { exact: true }).click();
  await expect(page.getByText(segments[2].text, { exact: true })).toBeVisible();
});

test('keep the player layout steady before the first chapter and across wrapped chapter titles', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await useLibrary(page);
  await useAudio(page);
  const delayedPrimer = {
    ...primer,
    outline: [
      { start_sec: 17, title_ja: '学校での変化', title_en: 'At school' },
      { start_sec: 28, title_ja: '既知の手法の組み合わせか、新しい発想か', title_en: 'Two-line topic' },
    ],
  };
  await page.route('**/api/episodes/school*', route => route.fulfill({
    json: {
      episode: { ...episodes[0], status: 'ready', error: null },
      primer: delayedPrimer,
      segments,
    },
  }));
  await page.goto('/#/episodes/school');
  await page.getByRole('button', { name: '再生する' }).click();
  const topic = page.locator('#chapter');
  const title = topic.getByRole('definition');
  const seek = page.locator('#seek');
  const toggle = page.locator('#toggle');
  const media = page.locator('#media');
  await expect(topic).toBeVisible();
  await expect(topic.getByRole('term')).toHaveText('今の話題');
  await expect(title).toHaveText('–');
  await expect.poll(() => media.evaluate(m => !m.paused && m.currentTime > 0)).toBe(true);
  await toggle.click();
  await expect.poll(() => media.evaluate(m => m.paused)).toBe(true);

  const layoutTop = (locator) =>
    locator.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  const chapterHeight = () => topic.evaluate((el) => el.getBoundingClientRect().height);
  const lineCount = () => title.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length;
  });
  const before = {
    chapterHeight: await chapterHeight(),
    seek: await layoutTop(seek),
    toggle: await layoutTop(toggle),
  };
  const expectSteadyLayout = async () => {
    expect(Math.abs((await chapterHeight()) - before.chapterHeight)).toBeLessThanOrEqual(1);
    expect(Math.abs((await layoutTop(seek)) - before.seek)).toBeLessThanOrEqual(1);
    expect(Math.abs((await layoutTop(toggle)) - before.toggle)).toBeLessThanOrEqual(1);
  };

  await page.getByRole('button', { name: '10秒進む' }).click();
  await expect.poll(() => media.evaluate(m => m.currentTime)).toBeGreaterThanOrEqual(9.5);
  await page.getByRole('button', { name: '10秒進む' }).click();
  await expect(title).toHaveText(delayedPrimer.outline[0].title_ja);
  expect(await lineCount()).toBe(1);
  await expectSteadyLayout();

  await page.getByRole('button', { name: '10秒戻る' }).click();
  await expect(title).toHaveText('–');
  await expectSteadyLayout();

  await page.getByRole('button', { name: '10秒進む' }).click();
  await expect(title).toHaveText(delayedPrimer.outline[0].title_ja);
  await page.getByRole('button', { name: '10秒進む' }).click();
  await expect(title).toHaveText(delayedPrimer.outline[1].title_ja);
  expect(await lineCount()).toBe(2);
  await expectSteadyLayout();

  await page.getByRole('button', { name: '最初に戻る' }).click();
  await expect(topic).toBeVisible();
  await expect(title).toHaveText('–');
  await expectSteadyLayout();
  await fitsViewport(page);
});

test('keep transcript highlight across silent gaps and pauses without losing scroll position', async ({ page }) => {
  const gappedSegments = [
    { start: 5, end: 6.5, text: 'First utterance after an intro pause.' },
    { start: 8, end: 18, text: 'Second utterance after a music break.' },
    { start: 24, end: 30, text: 'Third utterance.' },
    ...Array.from({ length: 20 }, (_, i) => ({
      start: 31 + i * 0.5,
      end: 31.4 + i * 0.5,
      text: 'Trailing line ' + i + ' to make the transcript list scrollable.',
    })),
  ];
  await useEpisode(page, 'ready', gappedSegments);
  await useAudio(page);
  await page.goto('/#/episodes/school');
  await page.getByRole('button', { name: '再生する' }).click();
  const media = page.locator('#media');
  await expect.poll(() => media.evaluate((m) => !m.paused && m.currentTime > 0)).toBe(true);
  await page.getByRole('button', { name: '一時停止' }).click();
  await expect.poll(() => media.evaluate((m) => m.paused)).toBe(true);
  await page.getByText('文字起こし', { exact: true }).click();
  const list = page.getByRole('list', { name: '時刻付きの文字起こし' });
  const active = page.locator('[aria-current="time"]');
  const seekMedia = (target) =>
    media.evaluate(
      (m, time) =>
        new Promise((resolve) => {
          m.addEventListener('seeked', () => resolve(), { once: true });
          m.currentTime = time;
        }),
      target,
    );

  // Before the first utterance (t < 5), no row is highlighted.
  await expect(active).toHaveCount(0);

  // Seek into the first utterance (t = 5.5), then skip forward 10s into the second utterance.
  await seekMedia(5.5);
  await expect(active).toHaveCount(1);
  await expect(active).toContainText(gappedSegments[0].text);

  await page.getByRole('button', { name: '10秒進む' }).click();
  await expect.poll(() => media.evaluate((m) => m.currentTime)).toBeGreaterThanOrEqual(15);
  await expect(active).toHaveCount(1);
  await expect(active).toContainText(gappedSegments[1].text);

  // Seek back into the gap after the first utterance (t = 7) while paused.
  await seekMedia(7);
  await expect(active).toHaveCount(1);
  await expect(active).toContainText(gappedSegments[0].text);

  // Play naturally from t = 5.8 through the gap (t = 6.5..8) into the second utterance (t >= 8).
  await seekMedia(5.8);
  await expect(active).toContainText(gappedSegments[0].text);
  await page.getByRole('button', { name: '再生' }).click();
  await expect.poll(() => media.evaluate((m) => !m.paused && m.currentTime >= 6.6)).toBe(true);
  expect(await media.evaluate((m) => m.currentTime)).toBeLessThan(8);
  await expect(active).toContainText(gappedSegments[0].text);
  await expect.poll(() => media.evaluate((m) => m.currentTime)).toBeGreaterThanOrEqual(8.1);
  await expect(active).toContainText(gappedSegments[1].text);

  // Pause, seek into the following gap (t = 20), wait for seeked to settle, and scroll manually.
  await page.getByRole('button', { name: '一時停止' }).click();
  await expect.poll(() => media.evaluate((m) => m.paused)).toBe(true);
  await seekMedia(20);
  await expect(active).toContainText(gappedSegments[1].text);

  await list.evaluate((el) => { el.scrollTop = 120; });
  const manualScroll = await list.evaluate((el) => el.scrollTop);
  expect(manualScroll).toBeGreaterThan(0);

  // Even if the media engine reports a clock nudge backward across a boundary while paused,
  // neither the highlighted row nor the manual scroll position changes without an explicit seek.
  await media.evaluate((m) => {
    Object.defineProperty(m, 'currentTime', { configurable: true, get: () => 4 });
    m.dispatchEvent(new Event('timeupdate'));
    delete m.currentTime;
  });
  await expect(active).toContainText(gappedSegments[1].text);
  expect(await list.evaluate((el) => el.scrollTop)).toBe(manualScroll);

  // Explicit seek back to 0:00 (before the first utterance) clears the highlight.
  await page.getByRole('button', { name: '最初に戻る' }).click();
  await expect.poll(() => media.evaluate((m) => m.currentTime)).toBe(0);
  await expect(active).toHaveCount(0);
});

test('click, tap, or keyboard activate transcript lines to play from the utterance start', async ({ page }, testInfo) => {
  await useEpisode(page, 'ready');
  await useAudio(page);
  await page.goto('/#/episodes/school');
  await page.getByRole('button', { name: '再生する' }).click();
  const media = page.locator('#media');
  await expect.poll(() => media.evaluate((m) => !m.paused && m.currentTime > 0)).toBe(true);
  await page.getByRole('button', { name: '一時停止' }).click();
  await expect.poll(() => media.evaluate((m) => m.paused)).toBe(true);

  await page.getByText('文字起こし', { exact: true }).click();
  const list = page.getByRole('list', { name: '時刻付きの文字起こし' });
  const lineBtn = (seg) => list.locator('button.transcript-jump').filter({ hasText: seg.text });

  // Verify touch target height >= 44px and underlined accent styling on the timestamp.
  const lineBox = await lineBtn(segments[3]).boundingBox();
  expect(lineBox.height).toBeGreaterThanOrEqual(44);
  const timeDecoration = await lineBtn(segments[3]).locator('.time').evaluate(
    (el) => getComputedStyle(el).textDecorationLine,
  );
  expect(timeDecoration).toContain('underline');

  // Clicking a line while paused seeks to its start and starts playback.
  await lineBtn(segments[3]).click();
  await expect.poll(() => media.evaluate((m) => !m.paused)).toBe(true);
  await expect.poll(() => media.evaluate((m) => m.currentTime)).toBeGreaterThanOrEqual(segments[3].start - 0.1);
  await expect(page.locator('[aria-current="time"]')).toContainText(segments[3].text);

  // Clicking another line while playing jumps to its start and continues playing.
  await lineBtn(segments[1]).click();
  await expect.poll(() => media.evaluate((m) => !m.paused)).toBe(true);
  await expect.poll(() => media.evaluate((m) => m.currentTime)).toBeGreaterThanOrEqual(segments[1].start - 0.1);
  expect(await media.evaluate((m) => m.currentTime)).toBeLessThan(segments[2].start);
  await expect(page.locator('[aria-current="time"]')).toContainText(segments[1].text);

  // Pause and verify keyboard navigation (:focus-visible on Chromium) and activation (Enter & Space).
  await page.getByRole('button', { name: '一時停止' }).click();
  await expect.poll(() => media.evaluate((m) => m.paused)).toBe(true);
  const btn5 = lineBtn(segments[5]);
  if (testInfo.project.name === 'Desktop Chrome') {
    await lineBtn(segments[4]).focus();
    await page.keyboard.press('Tab');
    await expect(btn5).toBeFocused();
    const focusStyle = await btn5.evaluate((el) => {
      const style = getComputedStyle(el);
      const pane = el.closest('.transcript-list').getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return {
        matchesFocusVisible: el.matches(':focus-visible'),
        offset: style.outlineOffset,
        insidePane: box.left >= pane.left - 1 && box.right <= pane.right + 1,
      };
    });
    expect(focusStyle.matchesFocusVisible).toBe(true);
    expect(focusStyle.offset).toBe('-3px');
    expect(focusStyle.insidePane).toBe(true);
  }
  await btn5.press('Enter');
  await expect.poll(() => media.evaluate((m) => !m.paused)).toBe(true);
  await expect.poll(() => media.evaluate((m) => m.currentTime)).toBeGreaterThanOrEqual(segments[5].start - 0.1);

  await page.getByRole('button', { name: '一時停止' }).click();
  await expect.poll(() => media.evaluate((m) => m.paused)).toBe(true);
  const btn0 = lineBtn(segments[0]);
  await btn0.focus();
  await btn0.press('Space');
  await expect.poll(() => media.evaluate((m) => !m.paused)).toBe(true);
  await expect.poll(() => media.evaluate((m) => m.currentTime)).toBeLessThan(segments[1].start);

  // Check narrow viewports (390px and 320px) fit without horizontal overflow.
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 664 });
    await fitsViewport(page);
  }
});

test('track episode play counts in episode list across full replays and ignore partial tail plays', async ({
  page,
}) => {
  await useLibrary(page);
  const shortWav = silentWav(4);
  await page.route(/\/fixture\.wav$/, (route) =>
    route.fulfill({
      contentType: 'audio/wav',
      headers: { 'accept-ranges': 'bytes' },
      body: shortWav,
    }),
  );

  await page.goto('/#/shows/bbc');
  const episodeList = page.locator('.episode-list');
  const firstRow = episodeList.getByRole('link', { name: /Is technology changing how we learn/ });
  const secondRow = episodeList.getByRole('link', { name: /Archive discussion 1\b/ });
  await expect(firstRow).toContainText('再生 0回');
  await expect(secondRow).toContainText('再生 0回');

  // 1st playthrough (with a mid-way pause & resume) -> increments only the played episode to 1回.
  await firstRow.click();
  await page.getByRole('button', { name: 'そのまま聴く' }).click();
  const media = page.locator('#media');
  await expect.poll(() => media.evaluate((m) => !m.paused && m.currentTime > 0.3)).toBe(true);
  await page.getByRole('button', { name: '一時停止' }).click();
  await expect.poll(() => media.evaluate((m) => m.paused)).toBe(true);
  await page.getByRole('button', { name: '再生' }).click();
  await expect.poll(() => media.evaluate((m) => m.ended), { timeout: 10_000 }).toBe(true);

  await page.getByRole('link', { name: /エピソードに戻る/ }).click();
  await page.getByRole('link', { name: /6 Minute English/ }).click();
  await expect(firstRow).toContainText('再生 1回');
  await expect(secondRow).toContainText('再生 0回');

  // 2nd playthrough from start to end -> increments to 2回 and persists across reload.
  await firstRow.click();
  await page.getByRole('button', { name: 'そのまま聴く' }).click();
  await expect.poll(() => media.evaluate((m) => !m.paused && m.currentTime > 0.2)).toBe(true);
  await expect.poll(() => media.evaluate((m) => m.ended), { timeout: 10_000 }).toBe(true);

  await page.getByRole('link', { name: /エピソードに戻る/ }).click();
  await page.getByRole('link', { name: /6 Minute English/ }).click();
  await expect(firstRow).toContainText('再生 2回');
  await page.reload();
  await expect(firstRow).toContainText('再生 2回');
  await expect(secondRow).toContainText('再生 0回');

  // Partial tail play (< 80% of 4s duration) does not increment play count.
  await firstRow.click();
  await page.getByRole('button', { name: 'そのまま聴く' }).click();
  await media.evaluate(
    (m) =>
      new Promise((resolve) => {
        const stopAtMeta = () => {
          m.pause();
          resolve();
        };
        if (m.readyState >= 1) stopAtMeta();
        else m.addEventListener('loadedmetadata', stopAtMeta, { once: true });
      }),
  );
  await expect.poll(() => media.evaluate((m) => m.paused)).toBe(true);
  expect(await media.evaluate((m) => m.currentTime)).toBeLessThan(1.0);
  await media.evaluate(
    (m) =>
      new Promise((resolve) => {
        m.addEventListener('seeked', () => resolve(), { once: true });
        m.currentTime = 3.5;
      }),
  );
  await page.getByRole('button', { name: '再生' }).click();
  await expect.poll(() => media.evaluate((m) => m.ended), { timeout: 10_000 }).toBe(true);

  await page.getByRole('link', { name: /エピソードに戻る/ }).click();
  await page.getByRole('link', { name: /6 Minute English/ }).click();
  await expect(firstRow).toContainText('再生 2回');

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 664 });
    await fitsViewport(page);
  }
});

test('show listening progress strip on the player, expand heatmap detail, and celebrate milestones once', async ({
  page,
}) => {
  await useLibrary(page, {
    initialProgress: {
      total_seconds: 3598, // 59m58s -> crossing 1h after 4s playback
      today_seconds: 0,
      week_seconds: 1800,
      total_plays: 0,
      streak_days: 2,
      expression_count: 18,
      activePastDays: 2,
    },
  });
  const shortWav = silentWav(4);
  await page.route(/\/fixture\.wav$/, (route) =>
    route.fulfill({
      contentType: 'audio/wav',
      headers: { 'accept-ranges': 'bytes' },
      body: shortWav,
    }),
  );

  // Open the player directly (typical workflow when repeating one episode across days).
  await page.goto('/#/play/school');
  const trigger = page.locator('.progress-trigger');
  await expect(trigger).toBeVisible();
  await expect(trigger).toContainText('累計 59分');
  await expect(trigger).toContainText('表現 18');
  expect((await trigger.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await expect(page.locator('#episode-plays')).toHaveText('この回 0回再生');
  await expect(page.locator('.celebration-card')).toHaveCount(0);

  // Open detail panel via keyboard Enter and verify focus stays on trigger.
  await trigger.focus();
  await page.keyboard.press('Enter');
  const detail = page.locator('#progress-detail');
  await expect(detail).toBeVisible();
  await expect(trigger).toBeFocused();
  await expect(detail).toContainText('年間目標 150時間');
  await expect(detail).toContainText('連続');
  await expect(detail).toContainText('直近1年間');
  await expect(detail).toContainText('12月');
  await expect(detail.locator('.heatmap-grid .grass-cell:not(.is-pad)')).toHaveCount(364);
  const scrolledToLatest = await detail.locator('.heatmap-scroll').evaluate((el) =>
    el.scrollWidth <= el.clientWidth + 1 || el.scrollLeft + el.clientWidth >= el.scrollWidth - 2,
  );
  expect(scrolledToLatest).toBe(true);

  // Narrow viewports fit cleanly while detail panel is expanded.
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 664 });
    await fitsViewport(page);
  }

  // Escape closes detail and returns focus to trigger.
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  await expect(trigger).toBeFocused();

  // Finish playback -> updates total time, episode play count, feedback, today's cell, and celebrates once.
  const media = page.locator('#media');
  await page.getByRole('button', { name: '再生' }).click();
  await expect.poll(() => media.evaluate((m) => m.ended), { timeout: 10_000 }).toBe(true);

  await expect(trigger).toContainText('累計 1時間');
  await expect(page.locator('#episode-plays')).toHaveText('この回 1回再生');
  await expect(page.locator('#listen-feedback')).toContainText('お疲れさま！');
  await expect(
    page.locator('.mini-grass .grass-cell[data-today="true"]'),
  ).toHaveAttribute('data-level', '1');
  const celebrationCard = page.locator('.celebration-card');
  await expect(celebrationCard).toBeVisible();
  await expect(celebrationCard).toContainText('累計1時間突破！');

  // Narrow viewports also fit cleanly while celebration banner is visible.
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 664 });
    await fitsViewport(page);
  }

  // Dismiss returns focus to trigger, and reload does not reappear the same milestone.
  const closeCelebration = celebrationCard.getByRole('button', { name: '閉じる' });
  const closeBox = await closeCelebration.boundingBox();
  expect(Math.min(closeBox.width, closeBox.height)).toBeGreaterThanOrEqual(44);
  await closeCelebration.click();
  await expect(celebrationCard).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.reload();
  await expect(trigger).toBeVisible();
  await expect(celebrationCard).toHaveCount(0);
});

// Records each saved goal. While `gate` is pending the server has not answered yet.
async function openGoal(page, totalSeconds = 3540) {
  await useLibrary(page, { initialProgress: { total_seconds: totalSeconds } });
  const server = { saved: [], fails: false, gate: null };
  await page.route('**/api/progress/goal', async (route) => {
    const { hours } = route.request().postDataJSON();
    const { fails, gate } = server;
    server.saved.push(hours);
    await gate;
    return fails ? route.abort() : route.fallback();
  });
  await page.goto('/');
  await page.locator('.progress-trigger').click();
  const detail = page.locator('#progress-detail');
  return {
    server,
    detail,
    edit: detail.getByRole('button', { name: '年間目標を変更' }),
    field: detail.getByRole('spinbutton', { name: '年間目標' }),
    note: detail.locator('.goal-note'),
  };
}

test('annual goal saves itself on Done, Enter or a tap outside, and never while typing', async ({ page }) => {
  const { server, detail, edit, field, note } = await openGoal(page);
  await expect(detail).toContainText('年間目標 150時間');
  await edit.click();
  await expect(field).toBeFocused();
  await expect(note).toHaveText('1日約25分');
  await field.fill('1');
  await field.fill('100');
  await expect(note).toHaveText('1日約16分');
  expect(server.saved).toEqual([]);

  // The iPhone number pad has no Return key. Its Done button only takes the focus away.
  await field.evaluate((el) => el.blur());
  await expect(note).toHaveText('保存しました');
  await expect(detail).toContainText('年間目標 100時間');
  await expect(field).toHaveCount(0);

  await edit.click();
  await field.fill('120');
  await field.press('Enter');
  await expect(edit).toBeFocused();
  await expect(detail).toContainText('年間目標 120時間');

  await edit.click();
  await field.fill('130');
  await detail.getByText('直近1年間', { exact: true }).click();
  await expect(detail).toContainText('年間目標 130時間');
  await expect.poll(() => server.saved).toEqual([100, 120, 130]);

  // Leaving the value alone or pressing Escape saves nothing.
  await edit.click();
  await detail.getByText('直近1年間', { exact: true }).click();
  await expect(field).toHaveCount(0);
  await edit.click();
  await field.fill('999');
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(detail).toBeVisible();
  await expect(edit).toBeFocused();

  for (const value of ['', '0', '2001', '12.5']) {
    await edit.click();
    await field.fill(value);
    await field.evaluate((el) => el.blur());
    await expect(note).toHaveText('整数1〜2000のみ');
    await expect(detail).toContainText('年間目標 130時間');
  }
  expect(server.saved).toEqual([100, 120, 130]);
  await page.reload();
  await page.locator('.progress-trigger').click();
  await expect(detail).toContainText('年間目標 130時間');
});

test('annual goal keeps an unfinished value across an app switch, and one tap on close saves it', async ({ page }) => {
  const { server, detail, edit, field } = await openGoal(page);
  await edit.click();
  await field.fill('20');
  // Switching apps fires blur on the field although it stays the active element, then refreshes on return.
  await field.evaluate((el) => el.dispatchEvent(new FocusEvent('blur')));
  const refreshed = page.waitForResponse('**/api/progress');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await refreshed;
  await expect(field).toHaveValue('20');
  await expect(field).toBeFocused();
  expect(server.saved).toEqual([]);

  // Typing goes on where it stopped.
  await page.keyboard.type('0');
  await expect(field).toHaveValue('200');
  await detail.getByRole('button', { name: '閉じる' }).click();
  await expect(detail).toBeHidden();
  await expect.poll(() => server.saved).toEqual([200]);
  await page.locator('.progress-trigger').click();
  await expect(detail).toContainText('年間目標 200時間');

  // Mobile Safari can leave the focus in the field when something else is tapped.
  await page.evaluate(() => document.addEventListener('mousedown', (event) => event.preventDefault()));
  await edit.click();
  await field.fill('210');
  await detail.getByText('直近1年間', { exact: true }).click();
  await expect(field).toHaveCount(0);
  await expect(detail).toContainText('年間目標 210時間');
  await edit.click();
  await field.fill('220');
  await detail.getByRole('button', { name: '閉じる' }).click();
  await expect(detail).toBeHidden();
  await expect.poll(() => server.saved).toEqual([200, 210, 220]);
});

test('annual goal reports a failed save for a retry and stores quick edits in order', async ({ page }) => {
  const { server, detail, edit, field, note } = await openGoal(page);
  await edit.click();
  await field.fill('160');
  await field.press('Enter');
  await expect(note).toHaveText('保存しました');
  server.fails = true;
  await edit.click();
  await field.fill('200');
  await detail.getByRole('button', { name: '閉じる' }).click();
  // The panel opens again, so that a failure is not missed.
  await expect(detail.getByRole('alert')).toHaveText('200時間に変更できませんでした。');
  await expect(note).toBeEmpty();
  await expect(detail).toContainText('年間目標 160時間');
  server.fails = false;
  await detail.getByRole('button', { name: 'もう一度試す' }).click();
  await expect(note).toHaveText('保存しました');
  await expect(detail.getByRole('alert')).toHaveCount(0);
  await expect(detail).toContainText('年間目標 200時間');

  const gate = Promise.withResolvers();
  server.gate = gate.promise;
  server.saved.length = 0;
  for (const value of ['210', '220', '230']) {
    await edit.click();
    await field.fill(value);
    await field.press('Enter');
    await expect(note).toHaveText('保存中…');
  }
  expect(server.saved).toEqual([210]);
  gate.resolve();
  await expect(note).toHaveText('保存しました');
  expect(server.saved).toEqual([210, 230]);
  await expect(detail).toContainText('年間目標 230時間');

  // An answer to the previous save does not disturb the next value being typed.
  const slow = Promise.withResolvers();
  server.gate = slow.promise;
  await edit.click();
  await field.fill('160');
  await field.press('Enter');
  await edit.click();
  await page.keyboard.type('2');
  const refreshed = page.waitForResponse('**/api/progress');
  slow.resolve();
  await refreshed;
  await page.keyboard.type('00');
  await expect(field).toHaveValue('200');
  await field.press('Enter');
  await expect(note).toHaveText('保存しました');
  expect(server.saved).toEqual([210, 230, 160, 200]);
});

test('annual goal editing fits narrow phones without moving the page', async ({ page }) => {
  const longTotal = 1234 * 3600 + 56 * 60;
  for (const [width, totalSeconds] of [[390, 3540], [320, 3540], [320, longTotal]]) {
    await page.setViewportSize({ width, height: 664 });
    const { detail, edit, field, note } = await openGoal(page, totalSeconds);
    const close = detail.getByRole('button', { name: '閉じる' });
    const before = await close.boundingBox();
    const total = await detail.locator('.goal-total').boundingBox();
    const bar = await detail.getByRole('progressbar').boundingBox();
    expect(Math.abs(total.x + total.width - (bar.x + bar.width))).toBeLessThan(1);
    await edit.click();
    const box = await field.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    // The field sits as close to the words as the number it replaces, and shows all four digits.
    const unit = await detail.getByText('時間', { exact: true }).boundingBox();
    const gap = unit.x - (box.x + box.width);
    expect(gap).toBeGreaterThan(1);
    expect(gap).toBeLessThan(6);
    await field.fill('2000');
    expect(await field.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const track = await detail.getByRole('progressbar').boundingBox();
    expect(track.y - (box.y + box.height)).toBeGreaterThan(6);
    expect(Math.abs((await note.boundingBox()).y - box.y)).toBeLessThan(44);
    expect((await close.boundingBox()).y).toBe(before.y);
    await fitsViewport(page);
    await field.fill('');
    expect((await close.boundingBox()).y).toBe(before.y);
    await field.press('Enter');
    await expect(note).toHaveText('整数1〜2000のみ');
    expect((await close.boundingBox()).y).toBe(before.y);
    // The focus ring reaches 3px out of the edit button.
    await expect(edit).toBeFocused();
    const label = await detail.getByText('年間目標 150時間').boundingBox();
    expect((await edit.boundingBox()).x - (label.x + label.width)).toBeGreaterThan(3);
  }
});

test('counts play at 80% without waiting for ended, repeats via restart, and carries progress across reload', async ({
  page,
}) => {
  await useLibrary(page);
  const shortWav = silentWav(6); // 80% = 4.8s, leaves 1.2s headroom before ended on slower CI runners
  await page.route(/\/fixture\.wav$/, (route) =>
    route.fulfill({
      contentType: 'audio/wav',
      headers: { 'accept-ranges': 'bytes' },
      body: shortWav,
    }),
  );

  // 1) Listening past 80% (~4.9s) and pausing before ended increments play count immediately.
  await page.goto('/#/play/school');
  const media = page.locator('#media');
  await expect(page.locator('#episode-plays')).toHaveText('この回 0回再生');
  await page.getByRole('button', { name: '再生' }).click();
  await expect.poll(() => media.evaluate((m) => m.currentTime >= 4.9), { intervals: [100], timeout: 10_000 }).toBe(true);
  await page.getByRole('button', { name: '一時停止' }).click();
  expect(await media.evaluate((m) => m.ended)).toBe(false);
  await expect(page.locator('#episode-plays')).toHaveText('この回 1回再生');
  await expect(page.locator('#listen-feedback')).toContainText('お疲れさま！');

  // 2) Hitting "最初に戻る" without reaching ended starts a new cycle; playing past 80% counts 2回.
  await page.getByRole('button', { name: '最初に戻る' }).click();
  await expect.poll(() => media.evaluate((m) => m.currentTime < 0.2), { intervals: [100] }).toBe(true);
  await page.getByRole('button', { name: '再生' }).click();
  await expect.poll(() => media.evaluate((m) => m.currentTime >= 4.9), { intervals: [100], timeout: 10_000 }).toBe(true);
  await page.getByRole('button', { name: '一時停止' }).click();
  await expect(page.locator('#episode-plays')).toHaveText('この回 2回再生');

  // 3) Split listening across a page reload (3.0s + 2.5s >= 4.8s) counts 3回.
  await page.getByRole('button', { name: '最初に戻る' }).click();
  await expect.poll(() => media.evaluate((m) => m.currentTime < 0.2), { intervals: [100] }).toBe(true);
  await page.getByRole('button', { name: '再生' }).click();
  await expect.poll(() => media.evaluate((m) => m.currentTime >= 3.0), { intervals: [100], timeout: 10_000 }).toBe(true);
  await page.getByRole('button', { name: '一時停止' }).click();
  await expect(page.locator('#episode-plays')).toHaveText('この回 2回再生');

  await page.reload();
  await expect(page.locator('#episode-plays')).toHaveText('この回 2回再生');
  await page.getByRole('button', { name: '再生' }).click();
  await expect.poll(() => media.evaluate((m) => m.currentTime >= 2.5), { intervals: [100], timeout: 10_000 }).toBe(true);
  await page.getByRole('button', { name: '一時停止' }).click();
  await expect(page.locator('#episode-plays')).toHaveText('この回 3回再生');
});

test('retries failed completion request on reconnect so play count is not lost', async ({
  page,
}) => {
  await useLibrary(page);
  const shortWav = silentWav(6); // 80% = 4.8s
  await page.route(/\/fixture\.wav$/, (route) =>
    route.fulfill({
      contentType: 'audio/wav',
      headers: { 'accept-ranges': 'bytes' },
      body: shortWav,
    }),
  );

  // Fail the first POST /played to simulate a subway/offline drop at 80%.
  let failOnce = true;
  await page.route('**/api/episodes/school/played', async (route) => {
    if (failOnce) {
      failOnce = false;
      return route.fulfill({ status: 503, json: { error: 'offline' } });
    }
    return route.fallback();
  });

  await page.goto('/#/play/school');
  const media = page.locator('#media');
  await expect(page.locator('#episode-plays')).toHaveText('この回 0回再生');
  const failedPlayed = page.waitForResponse(
    (res) => res.url().endsWith('/api/episodes/school/played') && res.status() === 503,
  );
  await page.getByRole('button', { name: '再生' }).click();
  await expect.poll(() => media.evaluate((m) => m.currentTime >= 4.9), { intervals: [100], timeout: 10_000 }).toBe(true);
  await page.getByRole('button', { name: '一時停止' }).click();
  await failedPlayed;

  // First POST failed -> still 0回 on screen, but queued in localStorage.
  await expect(page.locator('#episode-plays')).toHaveText('この回 0回再生');

  // Reconnect (`online` event) -> queued completion is retried and increments to 1回.
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('#episode-plays')).toHaveText('この回 1回再生');
  await expect(page.locator('#listen-feedback')).toContainText('お疲れさま！');
});

test('shows and episode pages display published date and duration without timestamp ambiguity', async ({
  page,
}) => {
  const customEpisodes = [
    {
      ...episodes[0],
      id: 'ep-mins',
      title: 'Eighteen minute show',
      published: '2026-11-20T12:00:00Z',
      duration: 1104,
      play_count: 2,
    },
    {
      ...episodes[0],
      id: 'ep-hours',
      title: 'Long interview',
      published: '2026-10-15T12:00:00Z',
      duration: 3930,
      play_count: 0,
    },
    {
      ...episodes[0],
      id: 'ep-secs',
      title: 'Quick trailer',
      published: '2026-10-01T12:00:00Z',
      duration: 45,
      play_count: 1,
    },
    {
      ...episodes[0],
      id: 'ep-no-date',
      title: 'Duration only episode',
      published: null,
      duration: 402,
      play_count: 0,
    },
    {
      ...episodes[0],
      id: 'ep-no-duration',
      title: 'Date only episode',
      published: '2026-09-01T12:00:00Z',
      duration: null,
      play_count: 0,
    },
    {
      ...episodes[0],
      id: 'ep-neither',
      title: 'Minimal episode',
      published: null,
      duration: null,
      play_count: 0,
    },
  ];
  await useLibrary(page);
  await page.route('**/api/shows/bbc', (route) =>
    route.fulfill({ json: { show, episodes: customEpisodes } }),
  );
  for (const ep of customEpisodes) {
    await page.route('**/api/episodes/' + ep.id, (route) =>
      route.fulfill({ json: { episode: ep, primer: null, segments: [] } }),
    );
  }

  await page.goto('/#/shows/bbc');
  const rowMeta = (title) =>
    page.locator('.list-row', { hasText: title }).locator('.row-meta');
  await expect(rowMeta('Eighteen minute show')).toHaveText(
    '2026/11/20 配信 · 18分 · 再生 2回',
  );
  await expect(rowMeta('Long interview')).toHaveText(
    '2026/10/15 配信 · 1時間5分 · 再生 0回',
  );
  await expect(rowMeta('Quick trailer')).toHaveText(
    '2026/10/1 配信 · 45秒 · 再生 1回',
  );
  await expect(rowMeta('Duration only episode')).toHaveText('6分 · 再生 0回');
  await expect(rowMeta('Date only episode')).toHaveText(
    '2026/9/1 配信 · 再生 0回',
  );
  await expect(rowMeta('Minimal episode')).toHaveText('再生 0回');
  await fitsViewport(page);

  await page.getByRole('link', { name: /Eighteen minute show/ }).click();
  await expect(page.locator('.page-head p')).toHaveText(
    '2026/11/20 配信 · 18分',
  );
  await fitsViewport(page);

  await page.goto('/#/episodes/ep-neither');
  await expect(page.locator('.page-head h1')).toHaveText('Minimal episode');
  await expect(page.locator('.page-head p')).toHaveCount(0);
});
