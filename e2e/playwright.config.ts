import { defineConfig } from '@playwright/test';

// End-to-end tests of the eleven features F1 to F11 of the PA#6 rubric. `npm run test:e2e` builds the
// web app, then runs them. Each worker starts its own server (support/server.ts).
export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  // Each worker holds a server, a Postgres database and a browser.
  workers: process.env.CI === undefined ? 3 : 2,
  forbidOnly: process.env.CI !== undefined,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    // The Chrome of the machine. The Ubuntu runner of GitHub has it too, so nothing is downloaded.
    channel: 'chrome',
    actionTimeout: 10_000,
    locale: 'vi-VN',
    timezoneId: 'Asia/Ho_Chi_Minh',
    trace: 'retain-on-failure',
  },
});
