import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './browser',
  outputDir: '../.cache/test-results',
  timeout: 45000,
  workers: 1,
  reporter: 'list',
  globalSetup: './browser/setup.js',
  use: { channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true, baseURL: 'http://127.0.0.1:3100', trace: 'retain-on-failure' },
});
