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
