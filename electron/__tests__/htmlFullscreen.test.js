const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("main window allows the fullscreen permission required by native video controls", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");

  // 请求和检查两个处理器都要放行，缺一个视频就进不了全屏。
  assert.match(source, /\.setPermissionRequestHandler\(\([^)]*\) => \{\s*callback\(\s*permission === "notifications"\s*\|\| permission === "fullscreen"/);
  assert.match(source, /\.setPermissionCheckHandler\(\([^)]*\) => \(\s*permission === "notifications"\s*\|\| permission === "fullscreen"/);
});
