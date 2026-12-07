const test = require("node:test");
const assert = require("node:assert/strict");
const { setTrustedMainWindowId } = require("../security");
const {
  allowClipboardPermissionRequest,
  allowClipboardPermissionCheck,
} = require("../clipboard-permissions");

const FILE_MAIN_URL = "file:///Applications/Nowen%20Note.app/Contents/Resources/frontend/dist/index.html?serverUrl=http%3A%2F%2F127.0.0.1%3A57892";
const DEV_MAIN_URL = "http://localhost:5173/";

function makeWebContents(id, url) {
  return { id, getURL: () => url };
}

test("allows clipboard read/write for trusted file:// main window (Univer Excel copy/paste)", () => {
  setTrustedMainWindowId(101);
  const wc = makeWebContents(101, FILE_MAIN_URL);

  for (const permission of ["clipboard-sanitized-write", "clipboard-read", "clipboard-write"]) {
    assert.equal(
      allowClipboardPermissionRequest(wc, permission, { isMainFrame: true, requestingUrl: FILE_MAIN_URL }),
      true,
    );
    assert.equal(
      allowClipboardPermissionCheck(wc, permission, "file://", { isMainFrame: true, securityOrigin: "file://" }),
      true,
    );
    assert.equal(
      allowClipboardPermissionCheck(wc, permission, "null", { isMainFrame: true }),
      true,
    );
  }
});

test("allows clipboard read/write for trusted localhost dev main window", () => {
  setTrustedMainWindowId(102);
  const wc = makeWebContents(102, DEV_MAIN_URL);

  assert.equal(
    allowClipboardPermissionRequest(wc, "clipboard-sanitized-write", { isMainFrame: true, requestingUrl: "http://localhost:5173/excel/123" }),
    true,
  );
  assert.equal(
    allowClipboardPermissionCheck(wc, "clipboard-read", "http://localhost:5173", { isMainFrame: true }),
    true,
  );
});

test("blocks clipboard access from subframes, foreign origins, other local files, or untrusted windows", () => {
  setTrustedMainWindowId(201);
  const trusted = makeWebContents(201, FILE_MAIN_URL);
  const untrusted = makeWebContents(999, FILE_MAIN_URL);

  // 子 iframe（HTML 附件预览 / 插件 iframe）必须被拒绝
  assert.equal(
    allowClipboardPermissionRequest(trusted, "clipboard-read", { isMainFrame: false, requestingUrl: FILE_MAIN_URL }),
    false,
  );
  assert.equal(
    allowClipboardPermissionCheck(trusted, "clipboard-sanitized-write", "file://", { isMainFrame: false }),
    false,
  );

  // 外部来源或其他本地路径必须被拒绝
  assert.equal(
    allowClipboardPermissionRequest(trusted, "clipboard-read", { isMainFrame: true, requestingUrl: "https://evil.example/" }),
    false,
  );
  assert.equal(
    allowClipboardPermissionCheck(trusted, "clipboard-read", "http://127.0.0.1:9999", { isMainFrame: true }),
    false,
  );
  assert.equal(
    allowClipboardPermissionRequest(trusted, "clipboard-read", { isMainFrame: true, requestingUrl: "file:///etc/passwd" }),
    false,
  );

  // 非主窗口 webContents 或非剪贴板权限必须被拒绝
  assert.equal(
    allowClipboardPermissionRequest(untrusted, "clipboard-sanitized-write", { isMainFrame: true, requestingUrl: FILE_MAIN_URL }),
    false,
  );
  assert.equal(
    allowClipboardPermissionRequest(trusted, "geolocation", { isMainFrame: true, requestingUrl: FILE_MAIN_URL }),
    false,
  );
});
