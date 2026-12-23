import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  type Profile = { id: string; enabled: number; authStatus: string };
  const state = {
    serverUrl: "https://notes.example.com",
    /** 每个账号库里的 sync_profiles，关库重开后仍在。 */
    profiles: new Map<string, Profile>(),
    databases: [] as Array<{ accountId: string; close: unknown }>,
    engines: [] as Array<{ options: { serverUrl: string; userId: string; transferPlugin?: unknown }; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }>,
    warm: vi.fn<[() => boolean], Promise<void>>(async () => undefined),
  };
  const openNativeDatabase = vi.fn(async (accountId: string) => {
    const run = vi.fn(async (sql: string, values: unknown[] = []) => {
      if (sql.includes("INSERT INTO sync_profiles") && !state.profiles.has(accountId)) {
        state.profiles.set(accountId, { id: String(values[0]), enabled: 1, authStatus: "ready" });
      }
      const profile = state.profiles.get(accountId);
      if (profile && sql.startsWith("UPDATE sync_profiles SET authStatus=")) {
        profile.authStatus = /authStatus='(\w+)'/.exec(sql)?.[1] ?? String(values[0]);
      }
      return { changes: 1 };
    });
    const query = vi.fn(async (sql: string) => sql.includes("sync_profiles")
      ? [state.profiles.get(accountId)].filter(Boolean) : [{ value: sql.includes("legacy") ? "[]" : "complete" }]);
    const db = {
      accountId, run, query, close: vi.fn(async () => undefined),
      transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work({ run, query: async () => [{ value: "[]" }] })),
    };
    state.databases.push(db);
    return db;
  });
  return { state, openNativeDatabase };
});
const { state } = mocks;

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } }));
vi.mock("@/lib/api.impl", () => ({
  getCurrentWorkspace: () => "personal", getServerUrl: () => mocks.state.serverUrl,
  setCurrentWorkspace: vi.fn(), SERVER_URL_CHANGED_EVENT: "nowen:server-url-changed",
}));
vi.mock("@aparajita/capacitor-secure-storage", () => ({ SecureStorage: { setKeyPrefix: async () => undefined, get: async () => null, set: async () => undefined } }));
vi.mock("@capacitor/app", () => ({ App: { addListener: async () => ({ remove: vi.fn() }) } }));
vi.mock("@capacitor/network", () => ({ Network: { addListener: async () => ({ remove: vi.fn() }) } }));
vi.mock("@/lib/mobileServerEndpointRuntime", () => ({ createMobileServerEndpointRuntime: () => ({ beforeSync: async () => undefined, refresh: async () => undefined, networkChanged: async () => undefined, recover: vi.fn(), dispose: vi.fn() }) }));
vi.mock("@/lib/mobileLocalAccountMigration", () => ({ migrateMobileLocalAccount: async () => undefined }));
vi.mock("@/lib/nativeLegacyFavorites", () => ({ prepareLegacyFavorites: async () => undefined }));
vi.mock("@/lib/localStore", () => ({
  getAllNotebooks: async () => [], getAllNotes: async () => [], getAllOfflineAttachmentJobs: async () => [],
  getAllTags: async () => [], getOfflineAttachmentsByNote: async () => [], setCurrentUser: vi.fn(),
}));
vi.mock("@/lib/mobileLocalFirstBridge", () => ({ installMobileLocalFirstBridge: () => () => undefined }));
vi.mock("@/lib/mobileSyncEngine", () => ({ createMobileSyncEngine: (options: { serverUrl: string; userId: string }) => {
  const engine = { options, start: vi.fn(), stop: vi.fn(), requestSync: vi.fn(), syncNow: vi.fn(), retryAttachments: vi.fn() };
  mocks.state.engines.push(engine);
  return engine;
} }));
vi.mock("@/lib/nativeAttachmentStore", () => ({ createNativeAttachmentStore: async () => ({}) }));
vi.mock("@/lib/nativeDatabase", () => ({ openNativeDatabase: mocks.openNativeDatabase }));
vi.mock("@/lib/nativeLocalRepository", () => ({ createNativeLocalRepository: () => ({
  backfillNoteTypesFromCachedTreeSnapshots: async () => 0, warmAttachmentUrls: mocks.state.warm,
}) }));
vi.mock("@/lib/syncLocalApi", () => ({ setSyncLocalAdminAdapter: vi.fn(), SYNC_CONFLICT_ENTITY_TYPES: [] }));
vi.mock("@/lib/offlineQueue", () => ({ clearQueue: vi.fn(), getQueue: () => [] }));

import { getAttachmentTransferPlugin } from "@/lib/attachmentTransferPlugin";
import { initializeMobileLocalFirstRuntime } from "@/lib/mobileLocalFirstRuntime";
import { MOBILE_SYNC_AUTH_REQUIRED_EVENT } from "@/lib/nativeOfflineSession";

let serial = 0;
/** 登录或续期：写入新令牌并像 authSession 那样通知。 */
async function signIn(userId: string, extra: object = {}) {
  localStorage.setItem("nowen-token", `h.${btoa(JSON.stringify({ userId, serial: ++serial, ...extra }))}.s`);
  window.dispatchEvent(new CustomEvent("nowen:token-changed", { detail: { authenticated: true } }));
  await initializeMobileLocalFirstRuntime();
}
const accountDatabases = () => state.databases.filter((db) => db.accountId !== "android-device-local");
const profileOf = (userId: string) => state.profiles.get(`${state.serverUrl}\n${userId}`)!;

describe("手机运行时只在换账号时重建", () => {
  beforeEach(() => {
    localStorage.clear();
    Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } });
  });
  afterEach(async () => {
    // 退出登录，彻底停掉本用例的运行时。
    localStorage.setItem("nowen-mobile-account-login-requested", "1");
    localStorage.removeItem("nowen-token");
    await initializeMobileLocalFirstRuntime();
    state.serverUrl = "https://notes.example.com";
    state.profiles.clear(); state.databases.length = 0; state.engines.length = 0;
    state.warm.mockReset().mockResolvedValue(undefined);
  });

  it("DCC-009: 续期后继续用原来的库和同步引擎，进行中的上传不会断", async () => {
    await signIn("user-1");
    for (let index = 0; index < 5; index++) await signIn("user-1");
    expect(accountDatabases()).toHaveLength(1);
    expect(accountDatabases()[0].close).not.toHaveBeenCalled();
    expect(state.engines).toHaveLength(1);
    expect(state.engines[0].start).toHaveBeenCalledOnce();
    expect(state.engines[0].stop).not.toHaveBeenCalled();
  });

  it("同步引擎拿到安装包里的原生附件传输，不会退回页面内存传输", async () => {
    await signIn("user-1");
    expect(state.engines[0].options.transferPlugin).toBe(getAttachmentTransferPlugin);
  });

  it("DCC-006: 换用户或换服务器会先停掉旧的再建新的", async () => {
    await signIn("user-1");
    await signIn("user-2");
    expect(state.engines[0].stop).toHaveBeenCalled();
    expect(accountDatabases()[0].close).toHaveBeenCalledOnce();
    state.serverUrl = "https://other.example.com";
    await signIn("user-2");
    expect(state.engines[1].stop).toHaveBeenCalled();
    expect(state.engines.map(({ options }) => [options.serverUrl, options.userId])).toEqual([
      ["https://notes.example.com", "user-1"], ["https://notes.example.com", "user-2"], ["https://other.example.com", "user-2"],
    ]);
  });

  it("DCC-009: 登录过期后重新登录同一账号，不重启应用就恢复同步", async () => {
    await signIn("user-1");
    window.dispatchEvent(new Event(MOBILE_SYNC_AUTH_REQUIRED_EVENT));
    await signIn("user-1");
    expect(profileOf("user-1").authStatus).toBe("ready");
    expect(state.engines).toHaveLength(1);
    expect(state.engines[0].stop).toHaveBeenCalled();
    expect(state.engines[0].start).toHaveBeenCalledTimes(2);
  });

  it("DCC-009: 用户手动暂停的同步不会因为重新登录而被打开", async () => {
    await signIn("user-1");
    profileOf("user-1").enabled = 0;
    window.dispatchEvent(new Event(MOBILE_SYNC_AUTH_REQUIRED_EVENT));
    await signIn("user-1");
    expect(profileOf("user-1")).toMatchObject({ enabled: 0, authStatus: "ready" });
    expect(state.engines[0].start).toHaveBeenCalledOnce();
  });

  it("手机时钟偏快时，刚拿到的令牌不会被当成已过期", async () => {
    await signIn("user-1", { exp: Math.floor(Date.now() / 1000) - 3600 });
    expect(state.engines[0].start).toHaveBeenCalledOnce();
    expect(profileOf("user-1").authStatus).toBe("ready");
  });

  it("DCC-003: 附件地址还没准备完，本机功能就已经可用；换账号后旧账号立即停止准备", async () => {
    state.warm.mockImplementation(() => new Promise<void>(() => undefined));
    await signIn("user-1");
    expect(state.engines[0].start).toHaveBeenCalledOnce();
    const isCurrent = state.warm.mock.calls[0][0];
    expect(isCurrent()).toBe(true);
    await signIn("user-2");
    expect(isCurrent()).toBe(false);
  });
});
