import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './e2e', workers: 1, timeout: 90000,
  use: { baseURL: process.env.SHELLDECK_BROWSER_ORIGIN ?? 'https://localhost:8443',
    viewport: { width: 1280, height: 900 }, trace: 'off',
    launchOptions: { executablePath: process.env.SHELLDECK_CHROMIUM_PATH } },
});
