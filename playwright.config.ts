import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/browser',
  workers: 1,
  timeout: 60000,
  use: {
    baseURL: process.env.BROWSER_BASE_URL || 'http://127.0.0.1:3000',
    browserName: 'chromium',
    viewport: { width: 1440, height: 1050 },
    trace: 'retain-on-failure',
  },
  reporter: 'list',
});
