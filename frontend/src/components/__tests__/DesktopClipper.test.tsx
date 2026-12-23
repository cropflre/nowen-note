import React, { act } from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { ClipperPairDialog, DesktopClipperSettings } from "../settings/DesktopClipper";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  baseUrl: "http://127.0.0.1:57892/api",
  info: vi.fn(),
  raise: vi.fn(),
  request: vi.fn(),
  connect: vi.fn(),
  listeners: new Map<string, (payload: unknown) => void>(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key}(${Object.values(params).join(",")})` : key),
  }),
}));
vi.mock("@/lib/api", () => ({ getBaseUrl: () => mocks.baseUrl }));
vi.mock("@/lib/authSession", () => ({ fetchWithAuthRefresh: mocks.request, getAccessToken: () => "local-session" }));
vi.mock("@/lib/desktopBridge", () => ({
  isDesktop: () => true,
  getAppInfo: mocks.info,
  bringToFrontForPairing: mocks.raise,
}));
vi.mock("@/lib/realtime", () => ({
  realtime: {
    connect: mocks.connect,
    on: (type: string, listener: (payload: unknown) => void) => {
      mocks.listeners.set(type, listener);
      return () => mocks.listeners.delete(type);
    },
  },
}));
vi.mock("@/lib/toast", () => ({ toast: { success: mocks.success, error: mocks.error } }));

const chromium = `chrome-extension://${"a".repeat(32)}`;
const firefox = "moz-extension://12345678-1234-1234-1234-123456789abc";
let root: Root | null = null;
let host: HTMLElement;
let showModal: Mock;

function pairRequest(overrides: Record<string, unknown> = {}) {
  return {
    type: "clipper:pair",
    requestId: "11111111-2222-3333-4444-555555555555",
    code: "482913",
    origin: chromium,
    expiresAt: Date.now() + 60_000,
    ...overrides,
  };
}

async function render(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root?.render(node));
}

/** 后端仍在等待确认的请求：页面用 GET 补查，用 POST 提交决定。 */
function waitingOnServer(request: unknown) {
  mocks.request.mockImplementation(
    async (_url: string, init: RequestInit) =>
      new Response(JSON.stringify(init.method === "GET" ? { request } : { ok: true }), { status: 200 }),
  );
}
const decisions = () => mocks.request.mock.calls.filter(([, init]) => init.method === "POST");
const connected = () => act(async () => mocks.listeners.get("connected")?.({}));
const receive = (message: unknown) => act(async () => mocks.listeners.get("clipper:pair")?.(message));
const button = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === label);
const dialog = () => host.querySelector("dialog");

beforeEach(() => {
  mocks.baseUrl = "http://127.0.0.1:57892/api";
  mocks.info.mockReset().mockResolvedValue({ runtime: "local", localServerUrl: "http://127.0.0.1:57892" });
  mocks.raise.mockReset().mockResolvedValue(undefined);
  mocks.request.mockReset();
  waitingOnServer(null);
  mocks.connect.mockReset();
  mocks.success.mockReset();
  mocks.error.mockReset();
  mocks.listeners.clear();
  // jsdom 没有实现 showModal；真实浏览器对已打开的弹窗重复调用会抛错，这里保持同样的约束
  showModal = vi.fn(function (this: HTMLElement) {
    if (this.hasAttribute("open")) throw new DOMException("already open", "InvalidStateError");
    this.setAttribute("open", "");
  });
  Object.assign(HTMLElement.prototype, { showModal });
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = null;
  vi.useRealTimers();
  Reflect.deleteProperty(HTMLElement.prototype, "showModal");
  document.body.innerHTML = "";
});

describe("浏览器剪藏配对弹窗", () => {
  it("收到有效请求时唤起窗口，并显示来源浏览器、配对码和剩余时间", async () => {
    await render(<ClipperPairDialog />);
    expect(dialog()).toBeNull();
    expect(mocks.raise).not.toHaveBeenCalled();

    await receive(pairRequest());
    expect(mocks.raise).toHaveBeenCalledTimes(1);
    expect(showModal).toHaveBeenCalledTimes(1);
    expect(dialog()?.textContent).toContain("482913");
    expect(dialog()?.textContent).toContain("clipper.browserChromium");
    expect(dialog()?.textContent).toContain(chromium);
    expect(dialog()?.textContent).toMatch(/clipper\.remaining\((59|60)\)/);
    // 弹窗打开时焦点落在第一个按钮上：误按回车只会拒绝，不会授权
    expect([...dialog()!.querySelectorAll("button, a, input, summary")][0].textContent).toBe("clipper.deny");
    expect(decisions()).toEqual([]);
  });

  it("区分 Firefox 来源", async () => {
    await render(<ClipperPairDialog />);
    await receive(pairRequest({ origin: firefox }));
    expect(dialog()?.textContent).toContain("Firefox");
    expect(dialog()?.textContent).not.toContain("clipper.browserChromium");
  });

  it("倒计时按到期时间计算，到期后关闭弹窗且不提交任何决定", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-22T08:00:00Z") });
    await render(<ClipperPairDialog />);
    await receive(pairRequest({ expiresAt: Date.now() + 5_000 }));
    expect(dialog()?.textContent).toContain("clipper.remaining(5)");
    await act(async () => vi.advanceTimersByTime(2_000));
    expect(dialog()?.textContent).toContain("clipper.remaining(3)");
    // 窗口隐藏时定时器会被节流，恢复后也要按真实时间显示
    vi.setSystemTime(Date.now() + 1_000);
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(dialog()?.textContent).toContain("clipper.remaining(1)");
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(dialog()).toBeNull();
    expect(decisions()).toEqual([]);
  });

  it.each([
    ["clipper.allow", true],
    ["clipper.deny", false],
  ])("点击 %s 时把用户的决定发给本机服务", async (label, approve) => {
    await render(<ClipperPairDialog />);
    await receive(pairRequest());
    await act(async () => button(label)!.click());
    expect(dialog()).toBeNull();
    expect(decisions()).toHaveLength(1);
    const [url, init] = decisions()[0];
    expect(url).toBe("http://127.0.0.1:57892/api/local/clipper/pair/11111111-2222-3333-4444-555555555555");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ approve });
  });

  it("按 Esc 关闭弹窗等同于拒绝", async () => {
    await render(<ClipperPairDialog />);
    await receive(pairRequest());
    await act(async () => dialog()!.dispatchEvent(new Event("cancel", { cancelable: true })));
    expect(JSON.parse(decisions()[0][1].body)).toEqual({ approve: false });
  });

  it("旧弹窗还开着时收到新的请求，改为显示新的配对码", async () => {
    await render(<ClipperPairDialog />);
    await receive(pairRequest());
    await receive(pairRequest({ requestId: "99999999-2222-3333-4444-555555555555", code: "105577", origin: firefox }));
    expect(host.querySelectorAll("dialog")).toHaveLength(1);
    expect(dialog()?.textContent).toContain("105577");
    expect(dialog()?.textContent).not.toContain("482913");
    expect(dialog()?.hasAttribute("open")).toBe(true);
    await act(async () => button("clipper.allow")!.click());
    expect(decisions()[0][0]).toContain("/pair/99999999-");
  });

  it("过期、格式不对的请求既不弹窗也不抢焦点", async () => {
    await render(<ClipperPairDialog />);
    await receive(pairRequest({ expiresAt: Date.now() - 1 }));
    await receive(pairRequest({ code: "12ab56" }));
    await receive(pairRequest({ requestId: "../credentials" }));
    expect(dialog()).toBeNull();
    expect(mocks.raise).not.toHaveBeenCalled();
  });

  it("唤起窗口失败时仍可在窗口内确认", async () => {
    mocks.raise.mockRejectedValue(new Error("no handler"));
    await render(<ClipperPairDialog />);
    await receive(pairRequest());
    expect(dialog()?.textContent).toContain("482913");
    await act(async () => button("clipper.allow")!.click());
    expect(decisions()).toHaveLength(1);
  });

  it("页面打开前就发来的请求已经错过推送，打开后补查并唤起窗口", async () => {
    waitingOnServer(pairRequest());
    await render(<ClipperPairDialog />);
    expect(mocks.request.mock.calls[0][0]).toBe("http://127.0.0.1:57892/api/local/clipper/pair");
    expect(dialog()?.textContent).toContain("482913");
    expect(mocks.raise).toHaveBeenCalledTimes(1);
    expect(decisions()).toEqual([]);
  });

  it("重新连上后补查断开期间的请求，已经处理过的不再弹出", async () => {
    await render(<ClipperPairDialog />);
    expect(dialog()).toBeNull();
    waitingOnServer(pairRequest());
    await connected();
    expect(dialog()?.textContent).toContain("482913");
    await act(async () => button("clipper.deny")!.click());
    await connected();
    await receive(pairRequest());
    expect(dialog()).toBeNull();
    expect(mocks.raise).toHaveBeenCalledTimes(1);
    expect(decisions()).toHaveLength(1);
  });

  it("补查失败时不提示错误，之后的推送照常弹窗", async () => {
    mocks.request.mockImplementation(async () => new Response("{}", { status: 403 }));
    await render(<ClipperPairDialog />);
    expect(dialog()).toBeNull();
    expect(mocks.error).not.toHaveBeenCalled();
    await receive(pairRequest());
    expect(dialog()?.textContent).toContain("482913");
  });

  it("当前连接的不是本机服务时不接收配对请求", async () => {
    mocks.baseUrl = "https://nas.example.com/api";
    await render(<ClipperPairDialog />);
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(mocks.listeners.has("clipper:pair")).toBe(false);
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe("设置里的浏览器剪藏状态", () => {
  const address = "http://127.0.0.1:57892";
  const grants = [
    { id: "aaaabbbbccccdddd", label: "Chromium · 482913", createdAt: "2026-12-20 01:02:03", lastUsedAt: "2026-12-22 04:05:06" },
    { id: "eeeeffff00001111", label: "Firefox · 105577", createdAt: "2026-12-21 01:02:03", lastUsedAt: null },
  ];
  const writeText = vi.fn();
  const details = () => host.querySelector("details");
  /** 地址只允许出现在可展开的区域里。 */
  const visibleText = () => {
    const copy = host.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("details:not([open]) > :not(summary)").forEach((node) => node.remove());
    return copy.textContent || "";
  };
  const respond = (items: unknown[]) => new Response(JSON.stringify({ items }), { status: 200 });
  const servePort = (port: number) => {
    mocks.baseUrl = `http://127.0.0.1:${port}/api`;
    mocks.info.mockResolvedValue({ runtime: "local", localServerUrl: `http://127.0.0.1:${port}` });
  };

  beforeEach(() => {
    mocks.request.mockImplementation(async () => respond(grants));
    writeText.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, "clipboard");
    vi.restoreAllMocks();
  });

  it("服务正常时说明插件可自动发现，本机地址默认收起、可展开复制", async () => {
    await render(<DesktopClipperSettings />);
    expect(host.querySelector('[role="status"]')?.textContent).toBe("clipper.running");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(details()?.open).toBe(false);
    expect(visibleText()).not.toContain("127.0.0.1");
    expect(visibleText()).toContain("clipper.address");

    await act(async () => { details()!.open = true; });
    expect(visibleText()).toContain(address);
    await act(async () => button("clipper.copy")!.click());
    expect(writeText).toHaveBeenCalledWith(address);
    expect(mocks.success).toHaveBeenCalledWith("clipper.copied");
  });

  it("只有插件会自动查找的端口才显示可自动发现，其他端口提示填写地址并展开", async () => {
    const source = readFileSync(path.resolve(process.cwd(), "../packages/nowen-clipper/src/lib/localChannel.ts"), "utf8");
    const ports = JSON.parse(source.match(/const ports = (\[[\d, ]+\]);/)![1]) as number[];
    expect(ports.length).toBeGreaterThan(0);
    for (const [port, discoverable] of [...ports.map((port) => [port, true] as const), [57891, false], [57896, false], [49152, false]] as const) {
      servePort(port);
      await render(<DesktopClipperSettings />);
      expect([port, host.querySelector('[role="status"]')?.textContent]).toEqual([port, discoverable ? "clipper.running" : "clipper.runningManual"]);
      expect([port, details()?.open]).toEqual([port, !discoverable]);
      act(() => root?.unmount());
      host.remove();
    }
  });

  it("读取授权失败时不显示运行中，也不误报尚未授权；刷新成功后恢复", async () => {
    mocks.request.mockImplementationOnce(async () => new Response("{}", { status: 503 }));
    await render(<DesktopClipperSettings />);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("clipper.unavailable");
    expect(host.textContent).not.toContain("clipper.running");
    expect(host.textContent).not.toContain("clipper.empty");
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="clipper.refresh"]')!.click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toBe("clipper.running");
    expect(host.textContent).toContain("Chromium · 482913");
  });

  it("结果返回之前显示正在检查，不提前显示运行中或尚未授权", async () => {
    let finish!: (response: Response) => void;
    mocks.request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await render(<DesktopClipperSettings />);
    expect(host.querySelector('[role="status"]')?.textContent).toBe("clipper.checking");
    expect(host.textContent).not.toContain("clipper.empty");
    await act(async () => finish(respond([])));
    expect(host.querySelector('[role="status"]')?.textContent).toBe("clipper.running");
    expect(host.textContent).toContain("clipper.empty");
  });

  it("列出已授权的浏览器和使用时间，确认后才撤销", async () => {
    await render(<DesktopClipperSettings />);
    const used = new Date("2026-12-22T04:05:06Z").toLocaleString();
    const created = new Date("2026-12-21T01:02:03Z").toLocaleString();
    expect(host.textContent).toContain(`clipper.used ${used}`);
    expect(host.textContent).toContain(`clipper.created ${created}`);

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await act(async () => button("clipper.revoke")!.click());
    expect(confirm).toHaveBeenCalledWith("clipper.revokePrompt(Chromium · 482913)");
    expect(mocks.request).toHaveBeenCalledTimes(1);

    confirm.mockReturnValue(true);
    mocks.request
      .mockImplementationOnce(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
      .mockImplementationOnce(async () => respond([grants[1]]));
    await act(async () => button("clipper.revoke")!.click());
    const [url, init] = mocks.request.mock.calls[1];
    expect(url).toBe(`${address}/api/local/clipper/credentials/aaaabbbbccccdddd`);
    expect(init.method).toBe("DELETE");
    expect(host.textContent).not.toContain("Chromium · 482913");
    expect(host.textContent).toContain("Firefox · 105577");
  });

  it("批准新的配对后自动刷新授权列表", async () => {
    let approved = false;
    mocks.request.mockImplementation(async (url: string, init: RequestInit) => {
      if (init.method === "POST") approved = true;
      return respond(approved && url.endsWith("/credentials") ? grants : []);
    });
    await render(<><ClipperPairDialog /><DesktopClipperSettings /></>);
    expect(host.textContent).toContain("clipper.empty");
    await receive(pairRequest());
    await act(async () => button("clipper.allow")!.click());
    expect(host.textContent).toContain("Chromium · 482913");
  });

  it("当前不是本机空间时不显示", async () => {
    mocks.baseUrl = "https://nas.example.com/api";
    await render(<DesktopClipperSettings />);
    expect(host.innerHTML).toBe("");
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
