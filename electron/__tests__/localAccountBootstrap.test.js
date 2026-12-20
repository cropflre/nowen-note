const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { requestLocalAccountBootstrap } = require("../localAccountBootstrap");

const source = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
const start = source.indexOf("async function ensureLocalAccount()");
const end = source.indexOf("async function resetLocalAccountAuth()", start);
const startup = source.slice(start, end);

test("startup uses non-destructive bootstrap, not the password-reset recovery endpoint", () => {
  assert.ok(start >= 0 && end > start);
  assert.match(startup, /requestLocalAccountBootstrap\(localApiRequest, password, localAccountCreationAllowed\)/);
  assert.match(source, /localAccountCreationAllowed = !fs\.existsSync\(dbPath\)/);
  assert.doesNotMatch(startup, /provisionLocalAdminAccount|\/auth\/desktop\/reset-local|\/auth\/login/);
  assert.match(source, /!localAuthBootstrapSucceeded\) return null/);
});

test("bootstrap never retries or resets for auth and transport failures", async () => {
  for (const status of [401, 403, 409, 423, 429, 500]) {
    let calls = 0;
    const result = await requestLocalAccountBootstrap(async (route) => {
      calls++;
      assert.equal(route, "/auth/desktop/bootstrap-local");
      return { status, data: { code: `status-${status}` } };
    }, "test-secret", false);
    assert.equal(result.account, null);
    assert.equal(result.reason, `status-${status}`);
    assert.equal(calls, 1);
  }
  const offline = await requestLocalAccountBootstrap(async () => {
    throw new Error("connection refused");
  }, "test-secret", false);
  assert.deepEqual(offline, { account: null, reason: "BACKEND_UNAVAILABLE" });
});

test("bootstrap reports a string reason when the response carries only an HTTP status", async () => {
  // The real forbidden response is { error: "forbidden" } with no code; the UI and logs need a string.
  for (const [status, data] of [[403, { error: "forbidden" }], [500, null], [404, undefined]]) {
    const result = await requestLocalAccountBootstrap(async () => ({ status, data }), "test-secret", false);
    assert.equal(result.account, null);
    assert.equal(result.reason, `HTTP_${status}`);
  }
});

test("bootstrap allows creation only when the database was absent before startup", async () => {
  const requests = [];
  const request = async (route, body, headers) => {
    requests.push({ route, body, headers });
    return { status: 200, data: { token: "token", user: { role: "admin" } } };
  };
  assert.ok((await requestLocalAccountBootstrap(request, "test-secret", false)).account);
  assert.ok((await requestLocalAccountBootstrap(request, "test-secret", true)).account);
  assert.equal(requests[0].headers["X-Nowen-Desktop-Allow-Create"], "0");
  assert.equal(requests[1].headers["X-Nowen-Desktop-Allow-Create"], "1");
  assert.equal(requests[0].body, null);
});

test("return after logout checks the window, runtime and confirmation, without account creation", async () => {
  const vm = require("node:vm");
  const start = source.indexOf('  ipcMain.handle("desktop:resume-local-auth",');
  const end = source.indexOf('\n  });', start);
  let calls = 0, prompts = 0;
  const context = {
    ipcMain: { handle: (_, handler) => { context.resume = handler; } },
    currentRuntime: "local", backendPort: 57892, mainWindow: {}, localAuthCache: null,
    assertMainWindowSender: () => true, isLiteOnlyBuild: () => false,
    getLocalLoginServerUrl: () => "http://127.0.0.1:57892", getLocalAccountSecret: () => "fake",
    requestLocalAccountBootstrap, writeSettings() {},
    dialog: { showMessageBox: async () => ({ response: prompts++ }) },
    localApiRequest: async (route, body, headers) => {
      calls++;
      assert.equal(route, "/auth/desktop/bootstrap-local");
      assert.equal(headers["X-Nowen-Desktop-Allow-Create"], "0");
      return { status: 200, data: { user: { username: "desktop", role: "admin" }, token: "fresh" } };
    },
  };
  vm.runInNewContext(source.slice(start, end + 6), context);
  assert.equal(await context.resume({}), null);
  context.assertMainWindowSender = () => null;
  context.currentRuntime = "remote";
  assert.equal(await context.resume({}), null);
  context.currentRuntime = "local";
  assert.equal((await context.resume({})).cancelled, true);
  assert.equal(calls, 0);
  assert.equal((await context.resume({})).token, "fresh");
  assert.equal(context.localAuthCache.token, "fresh");
  assert.equal(calls, 1);
});
