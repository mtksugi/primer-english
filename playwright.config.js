import { defineConfig, devices } from '@playwright/test';
import { appURL } from './tests/app-url.js';

const baseURL = 'http://127.0.0.1:4189';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.js',
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'on' },
  projects: [
    {
      name: 'Desktop Chrome',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 800 },
      },
    },
    { name: 'iPhone Safari', use: { ...devices['iPhone 13'] } },
  ],
  webServer: [
    {
      command: 'node tests/serve-ui.js',
      url: baseURL,
      reuseExistingServer: false,
    },
    {
      command: 'node tests/serve-app.js',
      url: appURL + '/api/shows',
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
