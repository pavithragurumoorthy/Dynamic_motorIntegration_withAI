import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 90_000,
  retries: 0,
  reporter: [['./reporters/excel-report.mjs'], ['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'https://dynamicform.vizzainsurance.com',
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    actionTimeout: 15_000,
    fullyParallel: false,
    workers: 1,
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});