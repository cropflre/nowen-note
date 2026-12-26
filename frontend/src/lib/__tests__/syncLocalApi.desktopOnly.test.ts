import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), desktop: false, baseUrl: "https://note.example.test/api" }));
vi.mock("@/lib/api", () => ({ getBaseUrl: () => mocks.baseUrl }));
vi.mock("@/lib/authSession", () => ({ getAccessToken: () => "token", fetchWithAuthRefresh: mocks.fetch }));
vi.mock("@/lib/desktopBridge", () => ({ isDesktop: () => mocks.desktop }));

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const load = () => import("@/lib/syncLocalApi");

beforeEach(() => {
  vi.resetModules();
  mocks.fetch.mockReset();
  mocks.desktop = false;
  mocks.baseUrl = "https://note.example.test/api";
});
afterEach(async () => { (await load()).setSyncLocalAdminAdapter(null); });

it("DCC-006: 网页和 iOS 没有本机同步，不向服务器发请求", async () => {
  const sync = await load();
  await expect(sync.fetchSyncSettings()).rejects.toBeInstanceOf(sync.SyncV2DisabledError);
  await expect(sync.loginSyncServer({ serverUrl: "https://other.example.test", username: "a", password: "secret" }))
    .rejects.toBeInstanceOf(sync.SyncV2DisabledError);
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("DCC-006: 桌面端直连的服务器说明不提供后不再反复询问，换到本机后照常可用", async () => {
  mocks.desktop = true;
  const sync = await load();
  mocks.fetch.mockResolvedValueOnce(reply(404, { code: "SYNC_LOCAL_DESKTOP_ONLY" }));
  await expect(sync.fetchSyncSettings()).rejects.toBeInstanceOf(sync.SyncV2DisabledError);
  await expect(sync.fetchSyncDiagnostics()).rejects.toBeInstanceOf(sync.SyncV2DisabledError);
  expect(mocks.fetch).toHaveBeenCalledOnce();

  mocks.baseUrl = "http://127.0.0.1:4100/api";
  mocks.fetch.mockImplementation(async () => reply(200, { mode: "device-only" }));
  await expect(sync.fetchSyncSettings()).resolves.toEqual({ mode: "device-only" });
  await expect(sync.fetchSyncSettings()).resolves.toEqual({ mode: "device-only" });
  expect(mocks.fetch).toHaveBeenCalledTimes(3);
});

it("手机本机适配器不受影响", async () => {
  const sync = await load();
  sync.setSyncLocalAdminAdapter(async () => ({ mode: "server" }) as never);
  await expect(sync.fetchSyncSettings()).resolves.toEqual({ mode: "server" });
  expect(mocks.fetch).not.toHaveBeenCalled();
});
