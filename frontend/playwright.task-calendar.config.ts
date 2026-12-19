import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e", testMatch: "task-calendar-compact.spec.ts", workers: 1, timeout: 90000,
  outputDir: "../docs/qa/artifacts/task-calendar-compact", reporter: "list",
  use: {
    headless: true, channel: process.env.PLAYWRIGHT_CHANNEL,
    locale: "zh-CN", timezoneId: "Asia/Shanghai", deviceScaleFactor: 1,
    screenshot: "only-on-failure", actionTimeout: 10000,
  },
});
