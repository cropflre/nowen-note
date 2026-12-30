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

// Runs the real resume handler; only the window checks, the dialog and the local HTTP call are replaced.
function resumeHarness(overrides = {}) {
  const vm = require("node:vm");
  const start = source.indexOf('  ipcMain.handle("desktop:resume-local-auth",');
  const end = source.indexOf('\n  });', start);
  assert.ok(start >= 0 && end > start);
  const context = {
    calls: 0, prompts: 0, settings: [],
    ipcMain: { handle: (_, handler) => { context.resume = handler; } },
    currentRuntime: "local", backendPort: 57892, mainWindow: {}, localAuthCache: null,
    assertMainWindowSender: () => null, isLiteOnlyBuild: () => false,
    getLocalLoginServerUrl: () => (context.backendPort ? `http://127.0.0.1:${context.backendPort}` : ""),
    getLocalAccountSecret: () => "fake",
    requestLocalAccountBootstrap, writeSettings: (patch) => context.settings.push(patch),
    dialog: { showMessageBox: async () => { context.prompts++; return { response: 1 }; } },
    localApiRequest: async (route, body, headers) => {
      context.calls++;
      assert.equal(route, "/auth/desktop/bootstrap-local", "resuming must never reset the account");
      assert.equal(headers["X-Nowen-Desktop-Allow-Create"], "0", "resuming must never create the account");
      return { status: 200, data: { user: { username: "desktop", role: "admin" }, token: "fresh" } };
    },
    ...overrides,
  };
  vm.runInNewContext(source.slice(start, end + 6), context);
  return context;
}

test("return after logout checks the window, runtime and confirmation, without account creation", async () => {
  const context = resumeHarness({
    assertMainWindowSender: () => ({ ok: false, error: "UNTRUSTED_SENDER" }),
    dialog: { showMessageBox: async () => ({ response: context.prompts++ }) },
  });
  assert.equal((await context.resume({})).error, "UNTRUSTED_SENDER");
  context.assertMainWindowSender = () => null;
  context.currentRuntime = "remote";
  assert.equal((await context.resume({})).error, "LOCAL_RUNTIME_UNAVAILABLE");
  assert.equal(context.prompts, 0, "nothing is asked before the window and runtime are accepted");
  context.currentRuntime = "local";
  assert.equal((await context.resume({})).cancelled, true);
  assert.equal(context.calls, 0);
  const resumed = await context.resume({});
  assert.equal(resumed.token, "fresh");
  assert.equal(resumed.serverUrl, "http://127.0.0.1:57892");
  assert.equal(context.localAuthCache.token, "fresh");
  assert.equal(context.calls, 1);
});

test("a refused return to the local account tells the login page why", async () => {
  for (const [status, data, expected] of [
    [409, { code: "LOCAL_ACCOUNT_REQUIRES_MANUAL_LOGIN" }, "LOCAL_ACCOUNT_REQUIRES_MANUAL_LOGIN"],
    [409, { code: "LOCAL_ACCOUNT_NOT_FOUND" }, "LOCAL_ACCOUNT_NOT_FOUND"],
    [403, { code: "LOCAL_ACCOUNT_DISABLED" }, "LOCAL_ACCOUNT_DISABLED"],
    [423, { code: "ACCOUNT_LOCKED" }, "ACCOUNT_LOCKED"],
    [403, { error: "forbidden" }, "HTTP_403"],
    [200, { user: { username: "someone", role: "admin" }, token: "other" }, "LOCAL_ACCOUNT_UNAVAILABLE"],
  ]) {
    const context = resumeHarness({ localApiRequest: async () => ({ status, data }) });
    const result = await context.resume({});
    assert.deepEqual({ ...result }, { ok: false, error: expected });
    assert.equal(context.localAuthCache, null);
    assert.deepEqual(context.settings, []);
  }
  const offline = resumeHarness({ localApiRequest: async () => { throw new Error("connect ECONNREFUSED"); } });
  assert.equal((await offline.resume({})).error, "BACKEND_UNAVAILABLE");
  const stopped = resumeHarness({ backendPort: 0 });
  assert.equal((await stopped.resume({})).error, "BACKEND_UNAVAILABLE");
  assert.equal(stopped.prompts, 0);
  const lite = resumeHarness({ isLiteOnlyBuild: () => true });
  assert.equal((await lite.resume({})).error, "LOCAL_RUNTIME_UNAVAILABLE");
});

test("a session obtained while the window, runtime or port changed is never handed over", async () => {
  const changes = {
    UNTRUSTED_SENDER: (context) => { context.assertMainWindowSender = () => ({ ok: false, error: "UNTRUSTED_SENDER" }); },
    LOCAL_RUNTIME_UNAVAILABLE: (context) => { context.currentRuntime = "remote"; },
    BACKEND_UNAVAILABLE: (context) => { context.backendPort = 57893; },
  };
  for (const [expected, change] of Object.entries(changes)) {
    const duringPrompt = resumeHarness();
    duringPrompt.dialog = { showMessageBox: async () => { change(duringPrompt); return { response: 1 }; } };
    assert.equal((await duringPrompt.resume({})).error, expected);
    assert.equal(duringPrompt.calls, 0);

    const duringRequest = resumeHarness();
    duringRequest.localApiRequest = async () => {
      change(duringRequest);
      return { status: 200, data: { user: { username: "desktop", role: "admin" }, token: "fresh" } };
    };
    const result = await duringRequest.resume({});
    assert.equal(result.error, expected);
    assert.equal("token" in result, false);
    assert.equal(duringRequest.localAuthCache, null);
  }
});

test("the local entry is offered only when this process can run the local service", () => {
  const vm = require("node:vm");
  const start = source.indexOf('  ipcMain.handle("app:info",');
  const end = source.indexOf('\n  });', start);
  assert.ok(start >= 0 && end > start);
  const info = ({ developmentUrl = "", lite = false, ...state }) => {
    const context = {
      ipcMain: { handle: (_, handler) => { context.info = handler; } },
      assertMainWindowSender: () => null, isLiteOnlyBuild: () => lite, getDevelopmentBackendUrl: () => developmentUrl,
      app: { getVersion: () => "1.6.7", getName: () => "Nowen Note" }, process: { platform: "darwin", arch: "arm64" },
      isMicrosoftStorePackage: () => false, readSettings: () => ({}),
      hasRenamedAccount: false, currentMode: "full", currentRuntime: "local", currentHideMenuBar: false, backendPort: 0, ...state,
    };
    vm.runInNewContext(source.slice(start, end + 6), context);
    return context.info({});
  };
  const external = info({ developmentUrl: "http://127.0.0.1:3001" });
  assert.equal(external.localRuntimeAvailable, false, "an external development backend has no managed desktop account");
  assert.equal(external.localServerUrl, "http://127.0.0.1:3001");
  assert.equal(info({ developmentUrl: "http://127.0.0.1:3001", backendPort: 57892 }).localRuntimeAvailable, true);
  assert.equal(info({ backendPort: 57892 }).localRuntimeAvailable, true);
  // A full build connected to a NAS has not started its backend yet and must still offer the first download.
  assert.equal(info({ currentMode: "lite", currentRuntime: "remote" }).localRuntimeAvailable, true);
  assert.equal(info({ lite: true, currentRuntime: "remote" }).localRuntimeAvailable, false);
});

test("DCC-006: explicit renamed login verifies the target and never replaces the NAS migration identity", async () => {
  const context = resumeHarness({
    localAuthCache: { token: "managed" },
    localApiRequest: async (_route, _body, headers) => {
      assert.equal(headers["X-Nowen-Desktop-Resume-Renamed"], "1");
      return { status: 200, data: { token: "old", user: { id: "old-id", username: "old-user", role: "admin" } } };
    },
  });
  const result = await context.resume({}, "renamed");
  assert.equal(result.token, "old");
  assert.equal(result.renamed, true);
  assert.equal(context.localAuthCache.token, "managed");
  assert.equal((await resumeHarness().resume({}, "renamed")).error, "LOCAL_ACCOUNT_UNAVAILABLE");
});
