import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { realtime } from "../realtime";
import { setServerTransportEndpoint } from "../serverEndpointState";
const publicUrl = "https://notes.example.com";
const lanUrl = "http://192.168.1.10:3001";
class Socket extends EventTarget {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  static all: Socket[] = [];
  readyState = 0;
  sent: string[] = [];
  constructor(readonly url: string) { super(); Socket.all.push(this); }
  send(value: string) { this.sent.push(value); }
  close() { this.readyState = 3; this.dispatchEvent(new Event("close")); }
  open() { this.readyState = 1; this.dispatchEvent(new Event("open")); }
}
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); Socket.all = [];
  localStorage.setItem("nowen-server-url", publicUrl); localStorage.setItem("nowen-token", "same-token");
  vi.stubGlobal("WebSocket", Socket);
});
afterEach(() => { realtime.disconnect(); setServerTransportEndpoint(publicUrl, publicUrl); vi.unstubAllGlobals(); });

describe("WebSocket endpoint selection", () => {
  it("allows a new connection if sign-out interrupts the handshake before close arrives", () => {
    realtime.connect();
    const first = Socket.all[0];
    first.close = () => { first.readyState = 2; };
    expect(realtime.isConnecting()).toBe(true);
    realtime.disconnect();
    expect(realtime.isConnecting()).toBe(false);
    realtime.connect();
    expect(Socket.all).toHaveLength(2);
    first.dispatchEvent(new Event("close"));
    expect(realtime.isConnecting()).toBe(true);
    Socket.all[1].open();
    expect(realtime.isConnecting()).toBe(false);
  });

  it("reconnects using LAN, replays subscriptions and ignores messages from the superseded socket", () => {
    realtime.connect(); const old = Socket.all[0]; old.open();
    realtime.subscribe("note:123"); realtime.setPresence("123", true);
    setServerTransportEndpoint(publicUrl, lanUrl);
    expect(Socket.all).toHaveLength(2);
    const current = Socket.all[1];
    expect(current.url).toBe("ws://192.168.1.10:3001/ws?token=same-token");
    current.open();
    expect(current.sent.map((value) => JSON.parse(value))).toEqual(expect.arrayContaining([
      { type: "subscribe", room: "note:123" }, { type: "presence", noteId: "123", editing: true },
    ]));
    old.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "force-logout" }) }));
    expect(localStorage.getItem("nowen-token")).toBe("same-token");
    setServerTransportEndpoint(publicUrl, publicUrl);
    expect(Socket.all[2].url).toBe("wss://notes.example.com/ws?token=same-token");
  });

  it("keeps an explicitly disconnected client disconnected when endpoints change", () => {
    realtime.connect(); realtime.disconnect();
    setServerTransportEndpoint(publicUrl, lanUrl);
    expect(Socket.all).toHaveLength(1);
  });
});

describe("桌面端实时通道与 REST 使用同一个地址", () => {
  const inject = (url: string) => window.history.replaceState({}, "", `/?serverUrl=${encodeURIComponent(url)}`);
  beforeEach(() => {
    localStorage.removeItem("nowen-server-url");
    (window as unknown as { nowenDesktop?: unknown }).nowenDesktop = { isDesktop: true };
  });
  afterEach(() => {
    delete (window as unknown as { nowenDesktop?: unknown }).nowenDesktop;
    window.history.replaceState({}, "", "/");
  });

  it("首次打开直接进入本机空间时没有保存过地址，使用主进程注入的本机地址", () => {
    inject("http://127.0.0.1:57892");
    realtime.connect();
    expect(Socket.all.map((socket) => socket.url)).toEqual(["ws://127.0.0.1:57892/ws?token=same-token"]);
    // 离线队列和本地缓存按这个键区分作用域，连接实时通道不能顺手改写它
    expect(localStorage.getItem("nowen-server-url")).toBeNull();
  });

  it("本机端口变化后不再连接上次的端口", () => {
    localStorage.setItem("nowen-server-url", "http://127.0.0.1:57892");
    inject("http://127.0.0.1:57893");
    realtime.connect();
    expect(Socket.all.map((socket) => socket.url)).toEqual(["ws://127.0.0.1:57893/ws?token=same-token"]);
  });

  it("用户手动连接远程服务器时不会被注入的本机地址覆盖", () => {
    localStorage.setItem("nowen-server-url", publicUrl);
    inject("http://127.0.0.1:57892");
    realtime.connect();
    expect(Socket.all.map((socket) => socket.url)).toEqual(["wss://notes.example.com/ws?token=same-token"]);
  });
});
