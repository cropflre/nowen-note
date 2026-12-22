import { defineConfig } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 先运行 `npx vite build`：用例由一次性后端直接托管构建产物。
// NOWEN_QA_NODE 可指定与后端原生模块匹配的 Node（默认当前 node）；TABLE_E2E_DIST 可指定其他产物目录。
const profile = process.env.TABLE_E2E_PROFILE ??= fs.mkdtempSync(path.join(os.tmpdir(), "nowen-v3-browser-"));
const backendPort = 5196;
process.env.TABLE_E2E_API = `http://127.0.0.1:${backendPort}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "table-editing.spec.ts",
  globalSetup: "./e2e/table-editing.setup.ts",
  workers: 3,
  fullyParallel: true,
  timeout: 60_000,
  outputDir: path.join(os.tmpdir(), "nowen-table-editing-artifacts"),
  reporter: "list",
  use: { channel: process.env.PLAYWRIGHT_CHANNEL, baseURL: `http://127.0.0.1:${backendPort}`, locale: "zh-CN", viewport: { width: 1280, height: 800 }, actionTimeout: 10_000, screenshot: "only-on-failure" },
  webServer: [
    {
      command: `"${process.env.NOWEN_QA_NODE || process.execPath}" --import ./backend/node_modules/tsx/dist/loader.mjs backend/tests/application-v3-browser-server.ts`,
      cwd: path.resolve(".."),
      env: { V3_BROWSER_PROFILE: profile, PORT: String(backendPort), FRONTEND_DIST: path.resolve(process.env.TABLE_E2E_DIST || "dist") },
      url: `http://127.0.0.1:${backendPort}/api/health`,
      timeout: 60_000,
    },
  ],
});
