// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ android: true, desktop: false, settings: vi.fn(), diagnostics: vi.fn(), me: vi.fn() }));

vi.mock("@/lib/mobileLocalMode", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/mobileLocalMode")>(),
  isAndroidNativeRuntime: () => env.android,
  isMobileLocalMode: () => false,
}));
vi.mock("@/lib/desktopBridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/desktopBridge")>(),
  isDesktop: () => env.desktop,
}));
vi.mock("@/lib/syncLocalApi", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/syncLocalApi")>(),
  fetchSyncSettings: env.settings,
  fetchSyncDiagnostics: env.diagnostics,
}));
vi.mock("@/lib/authSession", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/authSession")>(),
  getAccessToken: () => "token",
  fetchWithAuthRefresh: env.me,
}));

import {
  buildAdminDiagnosticItems,
  buildDiagnosticItems,
  buildDiagnosticReport,
  collectDiagnostics,
  type AdminServerDiagnostics,
} from "@/lib/systemDiagnostics";
import "@/i18n";
import { dropFailedUpload, getFailedUploads, keepFailedUpload } from "@/lib/failedUploads";
import { enqueue, getQueue, updateItem } from "@/lib/offlineQueue";
import { UploadRequestError } from "@/lib/uploadRequest";
import { getYjsPersistenceName } from "@/lib/yjsPersistenceName";
import { rememberUnsentCollab } from "@/lib/yjsUnsentNotes";

const MARK = "MARKER-9c1e";
const settings = (extra = {}) => ({
  mode: "server",
  activeProfile: { id: "p", name: `${MARK}-name`, serverUrl: `https://${MARK}.example.com`, enabled: true },
  profiles: [], authorized: true, authorizationState: "ready", engineRunning: true, ...extra,
});
const diagnostics = (extra = {}) => ({
  profileId: "p", serverUrl: `https://${MARK}.example.com`, deviceId: "d", lastSeenAt: null, localCursor: 1,
  lastSyncAt: "2026-12-21T10:00:00.000Z", lastError: null, pendingMutations: 0, conflictCount: 0, pendingSample: [],
  localDatabase: { sizeBytes: 4096 }, attachmentUploads: { pending: 0, failed: 0, unconfirmed: 0 },
  offline: { attachments: { pendingDownloads: 0, failedDownloads: 0 } }, ...extra,
});
const healthy = () => new Response(JSON.stringify({ status: "ok", service: "nowen-note", version: "1.6.7" }), { status: 200 });

let online = true;
beforeEach(() => {
  env.android = true;
  env.desktop = false;
  online = true;
  vi.stubGlobal("__APP_VERSION__", "1.6.7");
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  vi.stubGlobal("fetch", vi.fn(async () => healthy()));
  env.settings.mockResolvedValue(settings());
  env.diagnostics.mockResolvedValue(diagnostics());
  env.me.mockResolvedValue(new Response("{}", { status: 200 }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

async function inspect() {
  const snapshot = await collectDiagnostics();
  const items = buildDiagnosticItems(snapshot);
  const item = (id: string) => items.find((entry) => entry.id === id);
  return { snapshot, items, item };
}

describe("诊断判断", () => {
  it("reports everything as fine on a healthy device", async () => {
    const { items } = await inspect();
    expect(items.every((item) => item.status === "ok")).toBe(true);
  });

  it("blames the network, not the server, when the device is offline", async () => {
    online = false;
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    env.diagnostics.mockResolvedValue(diagnostics({ lastError: "NETWORK_UNAVAILABLE", pendingMutations: 3 }));
    const { item, items } = await inspect();
    expect(item("server")).toMatchObject({ status: "attention", message: "deviceOffline" });
    expect(item("pending")).toMatchObject({ message: "pendingSome", values: { count: 3 } });
    expect(items.some((entry) => entry.status === "error")).toBe(false);
    expect(items.some((entry) => entry.action === "syncNow")).toBe(false);
  });

  it("says the server is unreachable or timed out while the device is online", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect((await inspect()).item("server")).toMatchObject({ status: "error", message: "serverUnreachable" });

    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })));
    const pending = collectDiagnostics();
    await vi.advanceTimersByTimeAsync(8_100);
    expect(buildDiagnosticItems(await pending).find((entry) => entry.id === "server")).toMatchObject({ message: "serverTimeout" });
  });

  it("offers to sign in again when the login expired, without a second sync error", async () => {
    env.settings.mockResolvedValue(settings({ authorized: false, authorizationState: "expired" }));
    env.diagnostics.mockResolvedValue(diagnostics({ lastError: "AUTH_EXPIRED", pendingMutations: 2 }));
    const { item, items } = await inspect();
    expect(item("login")).toMatchObject({ status: "error", message: "loginExpired", action: "relogin" });
    expect(items.filter((entry) => entry.status === "error")).toHaveLength(1);
  });

  it("detects an expired web session from the status code", async () => {
    env.android = false;
    env.me.mockResolvedValue(new Response("{}", { status: 401 }));
    expect((await inspect()).item("login")).toMatchObject({ message: "loginExpired" });
  });

  it("shows failed attachments with a retry", async () => {
    env.diagnostics.mockResolvedValue(diagnostics({
      attachmentUploads: { pending: 1, failed: 2, unconfirmed: 0 },
      offline: { attachments: { pendingDownloads: 4, failedDownloads: 1 } },
    }));
    expect((await inspect()).item("attachments")).toMatchObject({
      status: "error", message: "attachmentsFailed", action: "retryAttachments", values: { failed: 3, upload: 1, download: 4 },
    });
  });

  it("手机的诊断不附带离线校验时，用单独的下载计数", async () => {
    env.diagnostics.mockResolvedValue(diagnostics({
      offline: undefined, attachmentUploads: { pending: 1, failed: 2, unconfirmed: 0 }, attachmentDownloads: { pending: 4, failed: 1 },
    }));
    expect((await inspect()).item("attachments")).toMatchObject({ message: "attachmentsFailed", values: { failed: 3, upload: 1, download: 4 } });
  });

  it("reports a local database that cannot be opened", async () => {
    env.diagnostics.mockRejectedValue(new Error("database locked"));
    const { item } = await inspect();
    expect(item("localDatabase")).toMatchObject({ status: "error", message: "localDatabaseError" });
    expect(item("pending")).toMatchObject({ status: "unknown" });
  });
});

const admin: AdminServerDiagnostics = {
  dataDir: { freeBytes: 5 * 1024 ** 3, totalBytes: 10 * 1024 ** 3 },
  attachmentStorage: { ok: true, driver: "local", code: null },
  backup: { lastSuccessAt: "2026-12-21T00:00:00.000Z", lastFailureAt: null, lastResult: "ok", degraded: false, autoBackupRunning: true },
};

describe("管理员检查", () => {
  it("flags low space, broken storage and failed backups", () => {
    const status = (value: AdminServerDiagnostics) => Object.fromEntries(buildAdminDiagnosticItems(value, null).map((item) => [item.id, item.status]));
    expect(status(admin)).toEqual({ databaseCheck: "unknown", dataDir: "ok", attachmentStorage: "ok", backup: "ok" });
    expect(status({
      dataDir: { freeBytes: 1024, totalBytes: 2048 },
      attachmentStorage: { ok: false, driver: "s3", code: "ATTACHMENT_STORAGE_NOT_WRITABLE" },
      backup: { ...admin.backup, lastResult: "failed" },
    })).toMatchObject({ dataDir: "error", attachmentStorage: "error", backup: "error" });
  });

  it("DCC-006: 服务器上有遗留的客户端同步配置时提醒管理员核对，报告里只有数量", async () => {
    const legacyDesktopSync = { profiles: 1, pendingMutations: 3, unresolvedConflicts: 2, workspaces: 1 };
    const item = (value: AdminServerDiagnostics) => buildAdminDiagnosticItems(value, null).find((entry) => entry.id === "legacyDesktopSync");
    expect(item(admin)).toBeUndefined();
    expect(item({ ...admin, legacyDesktopSync: null })).toBeUndefined();
    expect(item({ ...admin, legacyDesktopSync })).toEqual({
      id: "legacyDesktopSync", status: "attention", message: "legacyDesktopSync",
      values: { profiles: 1, pending: 3, conflicts: 2, workspaces: 1 },
    });

    const { snapshot, items } = await inspect();
    const dirty = { ...admin, legacyDesktopSync: { ...legacyDesktopSync, profiles: MARK, serverUrl: MARK } } as unknown as AdminServerDiagnostics;
    const report = buildDiagnosticReport(snapshot, items, dirty, null);
    expect(report.admin?.legacyDesktopSync).toEqual({ ...legacyDesktopSync, profiles: null });
    expect(JSON.stringify(report)).not.toContain(MARK);
  });
});

describe("诊断报告", () => {
  it("never contains note content, titles, file names, emails, tokens or addresses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ status: "ok", version: `1.6.7-${MARK}` }), { status: 200 })));
    env.diagnostics.mockResolvedValue(diagnostics({
      lastError: `正文 ${MARK} 标题 ${MARK} token=${MARK}`,
      lastErrorDiagnostic: { reason: MARK, entityId: MARK },
      attachmentUploads: { pending: 0, failed: 1, unconfirmed: 0, lastError: `${MARK}.pdf` },
      pendingSample: [{ entityType: "note", entityId: MARK, operation: "upsert", status: "failed", retryCount: 1, lastError: `${MARK}@example.com`, createdAt: "" }],
    }));
    const { snapshot, items } = await inspect();
    const dirtyAdmin = {
      ...admin,
      attachmentStorage: { ok: false, driver: `https://${MARK}?sig=${MARK}`, code: MARK, error: MARK },
      backup: { ...admin.backup, lastFailureAt: MARK, lastFailureReason: MARK },
      extra: MARK,
    } as unknown as AdminServerDiagnostics;
    const text = JSON.stringify(buildDiagnosticReport(snapshot, items, dirtyAdmin, null));
    expect(text).not.toContain(MARK);
    expect(text).not.toMatch(/https?:|example\.com|@/);
    expect(JSON.parse(text)).toMatchObject({ format: "nowen-diagnostics", sync: { lastErrorCode: "UNKNOWN" }, admin: { attachmentStorage: { driver: "other", code: "UNKNOWN" } } });
  });

  it("DCC-010: 协同写下还没送到的也算进待上传，别的账号的不算", async () => {
    env.android = false;
    localStorage.clear();
    localStorage.setItem("nowen-token", `x.${btoa(JSON.stringify({ userId: "alice" }))}.x`);
    rememberUnsentCollab(getYjsPersistenceName("n1", "alice"), "n1");
    rememberUnsentCollab(getYjsPersistenceName("n2", "bob"), "n2");
    expect((await inspect()).item("pending")).toMatchObject({ message: "pendingSome", values: { count: 1 } });
    localStorage.clear();
  });

  it("网页版写明没送到的修改和附件各是什么原因、有几处，不带标题和文件名", async () => {
    env.android = false;
    localStorage.clear();
    const edit = (noteId: string, patch: object) => {
      enqueue({ type: "updateNote", noteId, url: `/notes/${noteId}`, method: "PUT", body: { title: MARK, content: MARK, version: 1 } });
      updateItem(getQueue().find((item) => item.noteId === noteId)!.id, patch);
    };
    edit("waiting", {});
    edit("refused-1", { blocked: true, retryable: false, errorCode: "FORBIDDEN", lastHttpStatus: 403, message: MARK });
    edit("refused-2", { blocked: true, retryable: false, errorCode: `HTTP_403_${MARK}`, lastHttpStatus: 403, message: MARK });
    keepFailedUpload({
      noteId: "waiting", files: [new File(["x"], `${MARK}.pdf`)], error: new UploadRequestError(MARK, { code: "HTTP_ERROR", status: 413 }),
      upload: async () => [], spot: { available: () => true, insert: async () => true, release: () => undefined },
    });
    const { snapshot, items, item } = await inspect();
    expect(item("attachments")).toMatchObject({ status: "error", message: "attachmentsFailed", values: { failed: 1, upload: 0, download: 0 } });
    const text = JSON.stringify(buildDiagnosticReport(snapshot, items, null, null));
    expect(text).not.toContain(MARK);
    expect(JSON.parse(text)).toMatchObject({
      sync: { pendingChanges: 3, failures: [{ code: "FORBIDDEN", count: 2 }] },
      attachments: { pendingUpload: 0, failed: 1, failures: [{ code: "tooLarge", count: 1 }] },
    });
    getFailedUploads().forEach((upload) => dropFailedUpload(upload.id));
    localStorage.clear();
  });
});
