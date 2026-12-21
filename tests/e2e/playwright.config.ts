import { defineConfig } from '@playwright/test';

/** Runs against a freshly started stack. `scripts/e2e.sh` provides one and removes it afterwards. */
export default defineConfig({
  testDir: '.',
  // The files tell one story in order: later ones rely on accounts that earlier ones set up.
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  outputDir: '../../test-results',
  use: {
    // The certificate comes from the gateway's private CA.
    ignoreHTTPSErrors: true,
    // Set this to use a browser that is already installed instead of Playwright's own.
    launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    viewport: { width: 1280, height: 900 },
  },
});
