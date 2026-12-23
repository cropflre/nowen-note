const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const { isMicrosoftStorePackage } = require("../storeChannel");

const repoRoot = path.join(__dirname, "..", "..");

function readSource(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8").replace(/\r\n/g, "\n");
}

function loadConfigureWindowsAppUserModelId() {
  const mainSource = readSource("electron/main.js");
  const start = mainSource.indexOf("const WINDOWS_APP_USER_MODEL_ID =");
  assert.ok(start >= 0, "electron/main.js should define WINDOWS_APP_USER_MODEL_ID");
  const end = mainSource.indexOf("\nconfigureWindowsAppUserModelId();", start);
  assert.ok(end > start, "electron/main.js should invoke configureWindowsAppUserModelId()");

  const whenReadyIndex = mainSource.indexOf("app.whenReady()");
  assert.ok(whenReadyIndex > end, "configureWindowsAppUserModelId() must run before app.whenReady()");

  const ctx = {
    app: { isPackaged: true, setAppUserModelId() {} },
    process: { platform: "win32", windowsStore: false },
    isMicrosoftStorePackage,
  };
  vm.createContext(ctx);
  vm.runInContext(
    `${mainSource.slice(start, end)}\nglobalThis.__result = { WINDOWS_APP_USER_MODEL_ID, configureWindowsAppUserModelId };`,
    ctx,
  );
  return ctx.__result;
}

test("Windows AppUserModelID matches electron-builder appId", () => {
  const builderBase = readSource("electron/builder.base.config.js");
  const match = builderBase.match(/appId:\s*["']([^"']+)["']/);
  assert.ok(match, "builder.base.config.js should define appId");

  const { WINDOWS_APP_USER_MODEL_ID } = loadConfigureWindowsAppUserModelId();
  assert.equal(WINDOWS_APP_USER_MODEL_ID, match[1]);
});

test("configureWindowsAppUserModelId sets AUMID on direct Windows builds only", () => {
  const { WINDOWS_APP_USER_MODEL_ID, configureWindowsAppUserModelId } = loadConfigureWindowsAppUserModelId();

  const calls = [];
  const fakeApp = {
    isPackaged: true,
    setAppUserModelId(id) {
      calls.push(id);
    },
  };

  // Direct NSIS / unpackaged Windows build -> sets appId
  assert.equal(
    configureWindowsAppUserModelId({ electronApp: fakeApp, platform: "win32", windowsStore: false }),
    true,
  );
  assert.deepEqual(calls, [WINDOWS_APP_USER_MODEL_ID]);

  // Microsoft Store packaged build -> keeps system AppX AUMID
  calls.length = 0;
  assert.equal(
    configureWindowsAppUserModelId({ electronApp: fakeApp, platform: "win32", windowsStore: true }),
    false,
  );
  assert.deepEqual(calls, []);

  // Non-Windows platforms -> no-op
  assert.equal(
    configureWindowsAppUserModelId({ electronApp: fakeApp, platform: "darwin", windowsStore: false }),
    false,
  );
  assert.equal(
    configureWindowsAppUserModelId({ electronApp: fakeApp, platform: "linux", windowsStore: false }),
    false,
  );
  assert.deepEqual(calls, []);
});
