import { test, expect } from '@playwright/test';

const feed = 'https://example.org/news.xml';
const show = { id: 'bbc', title: '6 Minute English', feed_url: feed };
const episodes = [
  { id: 'school', title: 'Is technology changing how we learn?', description: 'How screens change classroom routines.', published: '2026-11-20', duration: 402 },
  ...Array.from({ length: 349 }, (_, index) => ({
    id: 'archive-' + index,
    title: 'Archive discussion ' + (index + 1),
    description: 'An earlier discussion from the archive.',
    published: '2026-10-15',
    duration: 370,
  })),
  { id: 'city', title: 'A greener city', description: 'A debate about trees in urban streets.', published: '2022-01-10', duration: 315 },
].map((episode) => ({ ...episode, show_id: show.id, show_title: show.title, audio_url: '/fixture.wav', status: 'new', error: null }));

// Each test starts with its own account and episode state. Unknown API requests fail the test.
async function useLibrary(page, { registerFails = false } = {}) {
  const shows = [{ ...show }];
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path === '/api/shows' && method === 'GET') {
      return route.fulfill({ json: { shows, suggestions: [{ title: 'Sample News', url: 'https://example.org/new.xml' }] } });
    }
    if (path === '/api/shows' && method === 'POST') {
      if (registerFails) {
        registerFails = false;
        return route.fulfill({ status: 400, json: { error: 'RSSを取得できません。URLを確認してください。' } });
      }
      const { url } = route.request().postDataJSON();
      expect(url).toBe('https://example.org/new.xml');
      const added = { id: 'news', title: 'Sample News', feed_url: url };
      shows.push(added);
      return route.fulfill({ json: { id: added.id } });
    }
    const current = shows.find((entry) => path === '/api/shows/' + entry.id);
    if (current && method === 'GET') {
      return route.fulfill({ json: { show: current, episodes: current.id === show.id ? episodes : [] } });
    }
    const selected = episodes.find((entry) => path === '/api/episodes/' + entry.id);
    if (selected && method === 'GET') {
      return route.fulfill({ json: { episode: selected, primer: null, segments: [] } });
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
  test('browse past episodes, search by English title and clear the search', async ({ page }) => {
    await useLibrary(page);
    await page.goto('/');
    await page.getByRole('link', { name: /6 Minute English/ }).click();
    await expect(page.getByRole('link', { name: /Is technology/ })).toBeVisible();
    const search = page.getByRole('searchbox');
    await search.fill('GREENER');
    await expect(page.getByRole('link', { name: /A greener city/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /Is technology/ })).toHaveCount(0);
    await search.fill('nothing matches');
    await expect(page.getByRole('link', { name: /A greener city/ })).toHaveCount(0);
    await search.fill('');
    await expect(page.getByRole('link', { name: /Is technology/ })).toBeVisible();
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
    await expect(page.getByRole('heading', { name: 'Sample News' })).toBeVisible();
    await fitsViewport(page);
  });

  test('return from an older episode to the expanded list', async ({ page }) => {
    await useLibrary(page);
    await page.goto('/#/shows/bbc');
    const older = page.getByRole('link', { name: /Archive discussion 55\b/ });
    await expect(older).toHaveCount(0);
    await page.getByRole('button', { name: 'さらに表示' }).click();
    await older.click();
    await expect(page.getByRole('heading', { name: 'Archive discussion 55' })).toBeVisible();
    await page.goBack();
    await expect(older).toBeVisible();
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
    { term: 'disruption', meaning_ja: '混乱', example_en: segments[1].text, start_sec: 10 },
    { term: 'blanket ban', meaning_ja: '一律禁止', example_en: segments[2].text, start_sec: 22 },
    { term: 'assessment', meaning_ja: '評価', example_en: segments[3].text, start_sec: segments[3].start },
    { term: 'achievement', meaning_ja: '成果', example_en: segments[4].text, start_sec: segments[4].start },
    { term: 'learning curve', meaning_ja: '習熟の過程', example_en: segments[5].text, start_sec: segments[5].start },
    { term: 'consensus', meaning_ja: '合意', example_en: segments[6].text, start_sec: segments[6].start },
  ],
};

async function useEpisode(page, initialState) {
  await useLibrary(page);
  let state = initialState;
  let submitted = 0;
  await page.route('**/api/episodes/school*', async (route) => {
    if (route.request().method() !== 'GET') throw new Error('Expected episode lookup');
    await route.fulfill({ json: {
      episode: { ...episodes[0], status: state, error: state === 'failed' ? '生成に失敗しました' : null },
      primer: state === 'ready' ? primer : null,
      segments: state === 'ready' ? segments : [],
    } });
  });
  await page.route('**/api/episodes/school/prepare', async (route) => {
    expect(route.request().method()).toBe('POST');
    submitted++;
    state = 'working';
    await route.fulfill({ status: 202, json: { status: state } });
  });
  return { setState(next) { state = next; }, count: () => submitted };
}

test.describe('Phase 2 · preparing to listen', () => {
  test('start once, recover after a failure and return to completed material', async ({ page }) => {
    const job = await useEpisode(page, 'new');
    await page.goto('/#/episodes/school');
    await page.getByRole('button', { name: '予習を作る' }).click();
    await expect.poll(job.count).toBe(1);
    await expect(page.getByRole('button', { name: '予習を作る' })).toHaveCount(0);
    job.setState('failed');
    await page.reload();
    await page.getByRole('button', { name: 'もう一度試す' }).click();
    await expect.poll(job.count).toBe(2);
    job.setState('ready');
    await expect(page.getByText(primer.summary_ja)).toBeVisible({ timeout: 15000 });
    await page.reload();
    await expect(page.getByText(primer.summary_ja)).toBeVisible();
    expect(job.count()).toBe(2);
    await fitsViewport(page);
  });

  test('read the topic, flow and first vocabulary, then open optional material', async ({ page }) => {
    await useEpisode(page, 'ready');
    await page.goto('/#/episodes/school');
    const summary = page.getByText(primer.summary_ja, { exact: true });
    const firstChapter = page.getByRole('listitem').filter({ hasText: primer.outline[0].title_ja });
    const firstTerm = page.getByText(primer.vocabulary[0].term, { exact: true });
    await expect(summary).toBeVisible();
    await expect(firstChapter).toBeVisible();
    await expect(firstTerm).toBeVisible();
    const [topic, chapter, term] = await Promise.all([summary, firstChapter, firstTerm].map((entry) => entry.boundingBox()));
    expect(chapter.y).toBeGreaterThan(topic.y);
    expect(term.y).toBeGreaterThan(chapter.y);
    const extra = page.getByText('consensus', { exact: true });
    await expect(extra).toBeHidden();
    await page.getByText('ほかの英語表現', { exact: true }).click();
    await expect(extra).toBeVisible();
    await fitsViewport(page);
  });

  test('keep the playback action focused while checking generation progress', async ({ page }) => {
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
