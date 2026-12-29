import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "document-viewer.spec.ts",
  workers: 1,
  timeout: 120_000,
  outputDir: "node_modules/.cache/document-viewer-e2e-results",
  use: { actionTimeout: 12_000, screenshot: "only-on-failure" },
});
