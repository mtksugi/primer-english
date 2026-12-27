import { test, expect } from '@playwright/test';
import { appURL } from './app-url.js';
import { silentWav } from './silent-wav.js';

test.use({ baseURL: appURL });

// API calls reach the real Worker and D1. Only the podcast host is replaced.
test('a listened episode keeps its play count in the database across a reload', async ({
  page,
}, testInfo) => {
  await page.route('https://podcast.example/harbor.wav', (route) =>
    route.fulfill({
      contentType: 'audio/wav',
      headers: { 'accept-ranges': 'bytes' },
      body: silentWav(6), // Counted at 80% = 4.8s.
    }),
  );
  const episode = page.getByRole('link', {
    name: 'A quiet harbor on ' + testInfo.project.name,
  });

  await page.goto('/');
  await page.getByRole('link', { name: 'Fictional Stories' }).click();
  await expect(episode).toContainText('再生 0回');
  await episode.click();
  await page.getByRole('button', { name: 'そのまま聴く' }).click();
  await expect(page.locator('#episode-plays')).toHaveText('この回 1回再生', {
    timeout: 15_000,
  });

  await page.getByRole('link', { name: 'エピソードに戻る' }).click();
  await page.getByRole('link', { name: '‹ Fictional Stories' }).click();
  await page.reload();
  await expect(episode).toContainText('再生 1回');
});
