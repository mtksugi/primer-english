import { test, expect } from '@playwright/test';
import { appURL } from './app-url.js';
import { serveWav, silentWav } from './silent-wav.js';

test.use({ baseURL: appURL });

// API calls reach the real Worker and D1. Only the podcast host is replaced.
test('a listened episode keeps its play count in the database across a reload', async ({
  page,
}, testInfo) => {
  // 6 seconds; a play is counted at 80% = 4.8s.
  await page.route('https://podcast.example/harbor.wav', serveWav(silentWav(6)));
  const episode = page.getByRole('link', {
    name: 'A quiet harbor on ' + testInfo.project.name,
  });

  await page.goto('/');
  await page.getByRole('link', { name: 'Fictional Stories' }).click();
  // Count from the stored value so that a retry of this test still works.
  const before = Number(/再生 (\d+)回/.exec(await episode.textContent())[1]);
  const after = before + 1;
  await episode.click();
  await page.getByRole('button', { name: 'そのまま聴く' }).click();
  await expect(page.locator('#episode-plays')).toHaveText('この回 ' + after + '回再生', {
    timeout: 15_000,
  });

  await page.getByRole('link', { name: 'エピソードに戻る' }).click();
  await page.getByRole('link', { name: '‹ Fictional Stories' }).click();
  await page.reload();
  await expect(episode).toContainText('再生 ' + after + '回');
});
