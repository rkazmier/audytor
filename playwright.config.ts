import { defineConfig } from '@playwright/test';

const port = 4310;
const channel = process.env['PW_CHANNEL']; // np. PW_CHANNEL=chrome, gdy nie ma przeglądarki Playwrighta

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'test-results',
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    locale: 'pl-PL',
    timezoneId: 'Europe/Warsaw',
    contextOptions: { reducedMotion: 'reduce' },
    trace: 'retain-on-failure',
    ...(channel ? { channel } : {}),
  },
  webServer: {
    command: `npm start -w @audytor/web -- --port ${port}`,
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env['CI'],
    timeout: 120_000,
  },
});
