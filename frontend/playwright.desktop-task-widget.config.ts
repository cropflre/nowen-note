import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "desktop-task-widget.spec.ts",
  workers: 1,
  timeout: 90_000,
  outputDir: "node_modules/.cache/desktop-task-widget-results",
  use: { actionTimeout: 10_000, screenshot: "only-on-failure" },
});
