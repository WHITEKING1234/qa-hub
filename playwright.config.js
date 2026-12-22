// @ts-check
const { defineConfig } = require('@playwright/test');

// BASE_URL задаётся в QA Hub → Настройки
module.exports = defineConfig({
  testDir: './tests',
  timeout: 30_000,
  retries: 1,
  use: {
    baseURL: process.env.BASE_URL || 'https://demo.playwright.dev/todomvc/',
    // на macOS 13 встроенный Chromium Playwright не ставится — используем установленный Google Chrome
    channel: process.env.PW_CHANNEL || 'chrome',
    headless: process.env.HEADED ? false : true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
});
