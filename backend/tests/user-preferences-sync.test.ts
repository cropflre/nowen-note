import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import type Database from "better-sqlite3";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-user-prefs-sync-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");

const USER_ID = "prefs-sync-user";
const OTHER_ID = "prefs-sync-other";

let app: Hono;
let getDb: () => Database.Database;
let closeDb: () => void;

function db() { return getDb(); }

async function requestJson(method: string, body?: unknown, userId = USER_ID) {
  const response = await app.request("/user-preferences", {
    method,
    headers: {
      "X-User-Id": userId,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() as any };
}

test.before(async () => {
  const [routeModule, schemaModule] = await Promise.all([
    import("../src/routes/user-preferences"),
    import("../src/db/schema"),
  ]);
  app = new Hono();
  app.route("/user-preferences", routeModule.default);
  getDb = schemaModule.getDb;
  closeDb = schemaModule.closeDb;
  db().prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run(USER_ID, USER_ID, "hash");
  db().prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run(OTHER_ID, OTHER_ID, "hash");
});

test.beforeEach(() => { db().prepare("DELETE FROM user_preferences").run(); });

test.after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("reads legacy flat preference rows and upgrades them on the next partial write", async () => {
  db().prepare(`
    INSERT INTO user_preferences (userId, preferencesJson, updatedAt)
    VALUES (?, ?, ?)
  `).run(USER_ID, JSON.stringify({ noteTitleAsAppTitle: true, readingDensity: "compact" }), "2026-07-01T00:00:00.000Z");

  const before = await requestJson("GET");
  assert.equal(before.status, 200);
  assert.equal(before.json.noteTitleAsAppTitle, true);
  assert.equal(before.json.readingDensity, "compact");
  assert.equal(before.json.codeBlockWordWrap, true);
  assert.deepEqual(before.json.hiddenNavigationModules, ["notifications"]);
  assert.equal(before.json.revision, 1);
  assert.equal(before.json.userId, USER_ID);

  const updated = await requestJson("PUT", { showNotesInNotebookTree: true, _baseRevision: 1 });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.noteTitleAsAppTitle, true);
  assert.equal(updated.json.showNotesInNotebookTree, true);
  assert.equal(updated.json.revision, 2);
  assert.equal(updated.json.conflict, false);

  const stored = db().prepare("SELECT preferencesJson FROM user_preferences WHERE userId = ?").get(USER_ID) as { preferencesJson: string };
  const parsed = JSON.parse(stored.preferencesJson);
  assert.equal(parsed.noteTitleAsAppTitle, true);
  assert.equal(parsed.showNotesInNotebookTree, true);
  assert.equal(parsed.__meta.version, 2);
  assert.equal(parsed.__meta.revision, 2);
});

test("merges stale field-level updates instead of replacing the whole document", async () => {
  const first = await requestJson("PUT", { noteTitleAsAppTitle: true, _baseRevision: 0 });
  assert.equal(first.json.revision, 1);

  const second = await requestJson("PUT", {
    readingDensity: "compact",
    editorFontSize: 22,
    noteTheme: "paper",
    _baseRevision: 0,
  });
  assert.equal(second.status, 200);
  assert.equal(second.json.conflict, true);
  assert.equal(second.json.revision, 2);
  assert.equal(second.json.noteTitleAsAppTitle, true);
  assert.equal(second.json.readingDensity, "compact");
  assert.equal(second.json.editorFontSize, 22);
  assert.equal(second.json.noteTheme, "paper");
  assert.ok(second.json.fieldUpdatedAt.noteTitleAsAppTitle);
  assert.ok(second.json.fieldUpdatedAt.readingDensity);
  assert.ok(second.json.fieldUpdatedAt.editorFontSize);
  assert.ok(second.json.fieldUpdatedAt.noteTheme);
});

test("prevents a second first-run migration from overwriting established remote preferences", async () => {
  const first = await requestJson("PUT", {
    noteTitleAsAppTitle: true,
    markdownDefaultViewMode: "preview",
    _baseRevision: 0,
    _migration: true,
  });
  assert.equal(first.json.revision, 1);

  const second = await requestJson("PUT", {
    noteTitleAsAppTitle: false,
    markdownDefaultViewMode: "split",
    _baseRevision: 0,
    _migration: true,
  });
  assert.equal(second.status, 200);
  assert.equal(second.json.conflict, true);
  assert.equal(second.json.noteTitleAsAppTitle, true);
  assert.equal(second.json.markdownDefaultViewMode, "preview");
  assert.equal(second.json.revision, 1);
});

test("keeps caches isolated per user and never persists sensitive unknown fields", async () => {
  const saved = await requestJson("PUT", {
    enableNoteTabs: true,
    apiKey: "should-never-be-stored",
    token: "also-secret",
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.enableNoteTabs, true);
  assert.equal("apiKey" in saved.json, false);
  assert.equal("token" in saved.json, false);

  const raw = db().prepare("SELECT preferencesJson FROM user_preferences WHERE userId = ?").get(USER_ID) as { preferencesJson: string };
  assert.doesNotMatch(raw.preferencesJson, /should-never-be-stored|also-secret|apiKey|token/);

  const other = await requestJson("GET", undefined, OTHER_ID);
  assert.equal(other.status, 200);
  assert.equal(other.json.enableNoteTabs, false);
  assert.equal(other.json.hasPreferences, false);
  assert.equal(other.json.userId, OTHER_ID);
});

test("rejects invalid values for known preference fields", async () => {
  const result = await requestJson("PUT", { readingDensity: "ultra-compact" });
  assert.equal(result.status, 400);
  assert.equal(result.json.code, "INVALID_USER_PREFERENCE");

  const invalidFontSize = await requestJson("PUT", { editorFontSize: 48 });
  assert.equal(invalidFontSize.status, 400);
  assert.equal(invalidFontSize.json.code, "INVALID_USER_PREFERENCE");

  const invalidNoteTheme = await requestJson("PUT", { noteTheme: "developer" });
  assert.equal(invalidNoteTheme.status, 400);
  assert.equal(invalidNoteTheme.json.code, "INVALID_USER_PREFERENCE");

  const invalidImagePasteMode = await requestJson("PUT", { remoteImagePasteMode: "unsafe" });
  assert.equal(invalidImagePasteMode.status, 400);
  assert.equal(invalidImagePasteMode.json.code, "INVALID_USER_PREFERENCE");
});

test("persists remote image paste policy per account with a safe default", async () => {
  const before = await requestJson("GET");
  assert.equal(before.json.remoteImagePasteMode, "localize");
  const saved = await requestJson("PUT", { remoteImagePasteMode: "ask" });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.remoteImagePasteMode, "ask");
  assert.equal((await requestJson("GET")).json.remoteImagePasteMode, "ask");
  assert.equal((await requestJson("GET", undefined, OTHER_ID)).json.remoteImagePasteMode, "localize");
});


test("syncs code block collapse policy per account and rejects invalid values", async () => {
  const before = await requestJson("GET");
  assert.equal(before.json.codeBlockCollapseMode, "long");
  const saved = await requestJson("PUT", { codeBlockCollapseMode: "collapsed" });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.codeBlockCollapseMode, "collapsed");
  assert.equal((await requestJson("GET")).json.codeBlockCollapseMode, "collapsed");
  assert.equal((await requestJson("GET", undefined, OTHER_ID)).json.codeBlockCollapseMode, "long");
  const invalid = await requestJson("PUT", { codeBlockCollapseMode: "sometimes" });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.code, "INVALID_USER_PREFERENCE");
});

test("DCC-006: code block word wrap persists per account without changing another user's preference", async () => {
  const before = await requestJson("GET");
  assert.equal(before.json.codeBlockWordWrap, true);

  const disabled = await requestJson("PUT", { codeBlockWordWrap: false });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.json.codeBlockWordWrap, false);
  assert.ok(disabled.json.fieldUpdatedAt.codeBlockWordWrap);
  assert.equal((await requestJson("GET")).json.codeBlockWordWrap, false);
  assert.equal((await requestJson("GET", undefined, OTHER_ID)).json.codeBlockWordWrap, true);

  const stored = db().prepare("SELECT preferencesJson FROM user_preferences WHERE userId = ?").get(USER_ID) as { preferencesJson: string };
  assert.equal(JSON.parse(stored.preferencesJson).codeBlockWordWrap, false);

  await requestJson("PUT", { codeBlockWordWrap: false }, OTHER_ID);
  const restored = await requestJson("PATCH", { codeBlockWordWrap: true });
  assert.equal(restored.status, 200);
  assert.equal((await requestJson("GET")).json.codeBlockWordWrap, true);
  assert.equal((await requestJson("GET", undefined, OTHER_ID)).json.codeBlockWordWrap, false);
});

test("rejects invalid code block word wrap values without replacing the saved preference", async () => {
  const saved = await requestJson("PUT", { codeBlockWordWrap: false });
  for (const value of ["false", 0, null, {}]) {
    const invalid = await requestJson("PUT", { codeBlockWordWrap: value });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.code, "INVALID_USER_PREFERENCE");
  }
  const after = await requestJson("GET");
  assert.equal(after.json.codeBlockWordWrap, false);
  assert.equal(after.json.revision, saved.json.revision);
});

test("rejects unauthenticated code block word wrap preference reads and writes", async () => {
  await requestJson("PUT", { codeBlockWordWrap: false });
  for (const method of ["GET", "PUT", "PATCH"]) {
    const response = await app.request("/user-preferences", {
      method,
      ...(method === "GET" ? {} : {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ codeBlockWordWrap: true }),
      }),
    });
    assert.equal(response.status, 401);
  }
  assert.equal((await requestJson("GET")).json.codeBlockWordWrap, false);
});


test("syncs navigation visibility preferences and rejects unknown module ids", async () => {
  const before = await requestJson("GET");
  assert.deepEqual(before.json.hiddenNavigationModules, ["notifications"]);
  assert.deepEqual(before.json.hiddenTaskCenterModules, []);

  const saved = await requestJson("PUT", {
    hiddenNavigationModules: ["tasks", "diary", "tasks"],
    hiddenTaskCenterModules: ["habits", "stats"],
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.hiddenNavigationModules, ["tasks", "diary"]);
  assert.deepEqual(saved.json.hiddenTaskCenterModules, ["habits", "stats"]);

  const invalidNav = await requestJson("PUT", { hiddenNavigationModules: ["tasks", "unknown-module"] });
  assert.equal(invalidNav.status, 400);
  assert.equal(invalidNav.json.code, "INVALID_USER_PREFERENCE");

  const invalidTask = await requestJson("PUT", { hiddenTaskCenterModules: ["habits", "tasks"] });
  assert.equal(invalidTask.status, 400);
  assert.equal(invalidTask.json.code, "INVALID_USER_PREFERENCE");
});


test("syncs navigation module order, appends future/default modules, and rejects unknown ids", async () => {
  const defaultOrder = [
    "issues", "ai-collaboration", "ai-memory", "all",
    "notifications", "favorites", "files", "diary", "tasks", "mindmaps", "ai-chat", "shares",
    "finance", "apps", "trash",
  ];
  const before = await requestJson("GET");
  assert.deepEqual(before.json.navigationModuleOrder, defaultOrder);

  const saved = await requestJson("PUT", { navigationModuleOrder: ["tasks", "favorites", "notifications"] });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.navigationModuleOrder, [
    "issues", "ai-collaboration", "ai-memory", "all",
    "tasks", "favorites", "notifications", "files", "diary", "mindmaps", "ai-chat", "shares",
    "finance", "apps", "trash",
  ]);
  assert.deepEqual((await requestJson("GET", undefined, OTHER_ID)).json.navigationModuleOrder, defaultOrder);

  const invalid = await requestJson("PUT", { navigationModuleOrder: ["tasks", "unknown-module"] });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.code, "INVALID_USER_PREFERENCE");
});

test("keeps formerly pinned navigation entries on top for orders saved before 1.6.3", async () => {
  // 1.6.2 及更早版本首次同步会上传完整偏好，其中的顺序只有这 8 个可排序模块。
  const legacyOrder = ["shares", "notifications", "favorites", "files", "diary", "tasks", "mindmaps", "ai-chat"];
  const upgradedOrder = ["issues", "ai-collaboration", "ai-memory", "all", ...legacyOrder, "finance", "apps", "trash"];
  db().prepare(`
    INSERT INTO user_preferences (userId, preferencesJson, updatedAt)
    VALUES (?, ?, ?)
  `).run(USER_ID, JSON.stringify({ navigationModuleOrder: legacyOrder }), "2026-11-01T00:00:00.000Z");

  assert.deepEqual((await requestJson("GET")).json.navigationModuleOrder, upgradedOrder);

  // 还没升级的设备继续写入 8 项顺序时，按同样规则补齐。
  const written = await requestJson("PUT", { navigationModuleOrder: legacyOrder });
  assert.equal(written.status, 200);
  assert.deepEqual(written.json.navigationModuleOrder, upgradedOrder);
  assert.deepEqual((await requestJson("GET")).json.navigationModuleOrder, upgradedOrder);
});


test("persists notification entry visibility per account and supports restoring it", async () => {
  assert.deepEqual((await requestJson("GET")).json.hiddenNavigationModules, ["notifications"]);

  const hidden = await requestJson("PUT", { hiddenNavigationModules: ["tasks", "notifications"] });
  assert.equal(hidden.status, 200);
  assert.deepEqual((await requestJson("GET")).json.hiddenNavigationModules, ["tasks", "notifications"]);
  assert.deepEqual((await requestJson("GET", undefined, OTHER_ID)).json.hiddenNavigationModules, ["notifications"]);

  const shown = await requestJson("PUT", { hiddenNavigationModules: ["tasks"] });
  assert.equal(shown.status, 200);
  assert.deepEqual((await requestJson("GET")).json.hiddenNavigationModules, ["tasks"]);

  const allShown = await requestJson("PUT", { hiddenNavigationModules: [] });
  assert.equal(allShown.status, 200);
  assert.deepEqual((await requestJson("GET")).json.hiddenNavigationModules, []);
  await requestJson("PUT", { readingDensity: "compact" });
  assert.deepEqual((await requestJson("GET")).json.hiddenNavigationModules, []);
});

test("syncs journal lock-on-entry preference per account", async () => {
  const before = await requestJson("GET");
  assert.equal(before.json.journalLockOnEntry, false);

  const saved = await requestJson("PUT", { journalLockOnEntry: true });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.journalLockOnEntry, true);
  assert.equal((await requestJson("GET")).json.journalLockOnEntry, true);
  assert.equal((await requestJson("GET", undefined, OTHER_ID)).json.journalLockOnEntry, false);

  const invalid = await requestJson("PUT", { journalLockOnEntry: "yes" });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.code, "INVALID_USER_PREFERENCE");
});


test("syncs note-list divider preference per account", async () => {
  const before = await requestJson("GET");
  assert.equal(before.json.showNoteListDividers, false);

  const saved = await requestJson("PUT", { showNoteListDividers: true });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.showNoteListDividers, true);
  assert.equal((await requestJson("GET")).json.showNoteListDividers, true);
  assert.equal((await requestJson("GET", undefined, OTHER_ID)).json.showNoteListDividers, false);

  const invalid = await requestJson("PUT", { showNoteListDividers: "yes" });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.code, "INVALID_USER_PREFERENCE");
});


test("DCC-006: template management visibility persists per account and rejects invalid or unauthenticated writes", async () => {
  assert.equal((await requestJson("GET")).json.showTemplateManagement, true);
  const hidden = await requestJson("PUT", { showTemplateManagement: false });
  assert.equal(hidden.status, 200);
  assert.equal((await requestJson("GET")).json.showTemplateManagement, false);
  assert.equal((await requestJson("GET", undefined, OTHER_ID)).json.showTemplateManagement, true);

  const invalid = await requestJson("PUT", { showTemplateManagement: "yes" });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.code, "INVALID_USER_PREFERENCE");
  const unauthorized = await app.request("/user-preferences", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ showTemplateManagement: true }),
  });
  assert.equal(unauthorized.status, 401);
  assert.equal((await requestJson("GET")).json.showTemplateManagement, false);

  await requestJson("PUT", { readingDensity: "compact" });
  assert.equal((await requestJson("GET")).json.showTemplateManagement, false);
  const shown = await requestJson("PUT", { showTemplateManagement: true });
  assert.equal(shown.status, 200);
  assert.equal((await requestJson("GET")).json.showTemplateManagement, true);
});

test("DCC-006: user time zone preference persists per account and rejects invalid or unauthenticated writes", async () => {
  assert.equal((await requestJson("GET")).json.timeZone, "auto");

  const tokyo = await requestJson("PUT", { timeZone: "Asia/Tokyo" });
  assert.equal(tokyo.status, 200);
  assert.equal(tokyo.json.timeZone, "Asia/Tokyo");
  assert.equal((await requestJson("GET")).json.timeZone, "Asia/Tokyo");
  assert.equal((await requestJson("GET", undefined, OTHER_ID)).json.timeZone, "auto");

  const newYork = await requestJson("PUT", { timeZone: "America/New_York" });
  assert.equal(newYork.status, 200);
  assert.equal((await requestJson("GET")).json.timeZone, "America/New_York");

  for (const bad of ["Invalid/Zone", "", "  Asia/Shanghai  ", "Shanghai", "+08:00", 123]) {
    const invalid = await requestJson("PUT", { timeZone: bad });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.code, "INVALID_USER_PREFERENCE");
  }
  assert.equal((await requestJson("GET")).json.timeZone, "America/New_York");

  const unauthorized = await app.request("/user-preferences", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ timeZone: "UTC" }),
  });
  assert.equal(unauthorized.status, 401);
  assert.equal((await requestJson("GET")).json.timeZone, "America/New_York");

  const resetAuto = await requestJson("PUT", { timeZone: "auto" });
  assert.equal(resetAuto.status, 200);
  assert.equal((await requestJson("GET")).json.timeZone, "auto");
});

test("DCC-006: note typography is validated, isolated by account and resettable", async () => {
  const noteTypography = {
    paper: "#ffeedc", darkColor: "#ffeedd", lineHeight: 1.85, before: 0, after: 8,
    indent: true, tabIndent: true, headings: { h6: { font: "kai", size: 19, weight: 500, left: 8 } },
  };
  assert.equal((await requestJson("PUT", { noteTypography }, "")).status, 401);
  const saved = await requestJson("PUT", { noteTypography });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.noteTypography, noteTypography);
  assert.equal((await requestJson("PUT", { noteTypography })).json.revision, saved.json.revision);
  assert.deepEqual((await requestJson("GET", undefined, OTHER_ID)).json.noteTypography, {});
  for (const invalid of [{ paper: "url(x)" }, { lineHeight: 0 }, { headings: { h7: {} } },
    { headings: { h1: { size: 97 } } }, { tabIndent: "true" }, { css: "body{}" }, null]) {
    assert.equal((await requestJson("PATCH", { noteTypography: invalid })).status, 400);
  }
  await requestJson("PUT", { editorFontSize: 16 });
  assert.deepEqual((await requestJson("GET")).json.noteTypography, noteTypography);
  assert.deepEqual((await requestJson("PATCH", { noteTypography: {} })).json.noteTypography, {});
});

test("mobile-bootstrap returns complete synced preferences with revision and GET /user-preferences disables HTTP caching", async () => {
  const saved = await requestJson("PUT", {
    readingDensity: "compact",
    hiddenNavigationModules: ["notifications", "finance", "apps"],
    hiddenTaskCenterModules: ["habits", "stats"],
    defaultEditorMode: "md",
    codeBlockTheme: "dracula",
    codeBlockCollapseMode: "collapsed",
    codeBlockWordWrap: false,
    noteListTitleOnly: true,
    folderAutoLockMinutes: 30,
    folderLockOnBackground: false,
    journalLockOnEntry: true,
    showTemplateManagement: false,
    timeZone: "Asia/Shanghai",
  });
  assert.equal(saved.status, 200);

  const directRes = await app.request("/user-preferences", {
    method: "GET",
    headers: { "X-User-Id": USER_ID },
  });
  assert.equal(directRes.status, 200);
  assert.equal(directRes.headers.get("cache-control"), "private, no-store");
  const directJson = await directRes.json() as Record<string, unknown>;

  const bootstrapRes = await app.request("/user-preferences/mobile-bootstrap?workspaceId=personal", {
    method: "GET",
    headers: { "X-User-Id": USER_ID },
  });
  assert.equal(bootstrapRes.status, 200);
  const bootstrapJson = await bootstrapRes.json() as { preferences: Record<string, unknown> };
  assert.deepEqual(bootstrapJson.preferences, directJson);
  assert.equal(bootstrapJson.preferences.revision, saved.json.revision);
  assert.equal(bootstrapJson.preferences.userId, USER_ID);
  assert.deepEqual(bootstrapJson.preferences.hiddenNavigationModules, ["notifications", "finance", "apps"]);
  assert.equal(bootstrapJson.preferences.timeZone, "Asia/Shanghai");
  assert.equal(bootstrapJson.preferences.codeBlockWordWrap, false);
});
