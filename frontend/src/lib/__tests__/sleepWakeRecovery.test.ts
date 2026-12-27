// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { forgetSeenBodies, rememberPageBody, rememberServerBody } from "@/lib/noteBody";
import { enqueue, getQueue, isBuiltOn, shouldEnqueue } from "@/lib/offlineQueue";
import { realtime } from "@/lib/realtime";

function makeJwt(payload: Record<string, unknown>): string {
  const encode = (obj: Record<string, unknown>) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.sig`;
}

class MockSocket extends EventTarget {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  static all: MockSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  constructor(readonly url: string) {
    super();
    MockSocket.all.push(this);
  }
  send(value: string) { this.sent.push(value); }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
}

describe("sleep / wake recovery: 401 refresh, ERR_NETWORK_IO_SUSPENDED and WS reconnect", () => {
  const originalConnIdDesc = Object.getOwnPropertyDescriptor(window, "__nowenGetConnectionId");

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    MockSocket.all = [];
    Object.defineProperty(window, "__nowenGetConnectionId", {
      value: () => "conn-sleep-1",
      configurable: true,
    });
  });

  afterEach(() => {
    realtime.disconnect();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (originalConnIdDesc) Object.defineProperty(window, "__nowenGetConnectionId", originalConnIdDesc);
    else Reflect.deleteProperty(window, "__nowenGetConnectionId");
  });

  it("does not blindly double-PUT a same-origin note save when lid-close drops the response (prevents spurious 409 and preserves X-Connection-Id)", async () => {
    const token = makeJwt({ userId: "u1", jti: "s1", tver: 1, exp: Math.floor(Date.now() / 1000) + 900 });
    localStorage.setItem("nowen-token", token);
    localStorage.setItem("nowen-refresh-token", "refresh-1");

    const fetchMock = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await api.updateNote("note-sleep-1", {
      title: "Sleep test",
      content: "trailing-marker-1",
      contentText: "trailing-marker-1",
      version: 5,
    });

    // Must NOT resend a second blind PUT without X-Connection-Id on same-origin sleep drop
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((res as { __offlineQueued?: boolean }).__offlineQueued).toBe(true);
    expect(getQueue().filter((item) => item.noteId === "note-sleep-1")).toHaveLength(1);
    // X-Connection-Id provider must remain intact
    expect((window as unknown as { __nowenGetConnectionId?: () => string | null }).__nowenGetConnectionId?.()).toBe("conn-sleep-1");
  });

  it("does not blindly retry a cross-origin PUT without X-Connection-Id after this origin already accepted X-Connection-Id", async () => {
    localStorage.setItem("nowen-server-url", "https://nas.example.com");
    const token = makeJwt({ userId: "u1", jti: "s1", tver: 1, exp: Math.floor(Date.now() / 1000) + 900 });
    localStorage.setItem("nowen-token", token);
    localStorage.setItem("nowen-refresh-token", "refresh-1");

    const fetchMock = vi.fn()
      // First request proves server accepts X-Connection-Id
      .mockResolvedValueOnce(Response.json({ id: "u1", username: "alice" }))
      // Next PUT drops response during lid-close sleep
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchMock);

    await api.getMe();
    const res = await api.updateNote("note-sleep-nas", {
      title: "NAS Sleep",
      content: "trailing-marker-2",
      contentText: "trailing-marker-2",
      version: 10,
    });

    // 1 for getMe + 1 for updateNote (NO blind 2nd PUT)
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((res as { __offlineQueued?: boolean }).__offlineQueued).toBe(true);
    expect((window as unknown as { __nowenGetConnectionId?: () => string | null }).__nowenGetConnectionId?.()).toBe("conn-sleep-1");
  });

  it("enqueues a note save without marking sent when token refresh is transiently unavailable on wakeup", async () => {
    const expired = makeJwt({ userId: "u1", jti: "s1", tver: 1, exp: Math.floor(Date.now() / 1000) - 60 });
    localStorage.setItem("nowen-token", expired);
    localStorage.setItem("nowen-refresh-token", "refresh-1");

    const err = Object.assign(new Error("暂时无法续期登录状态"), { name: "RefreshUnavailableError" });
    expect(shouldEnqueue("/notes/note-refresh-1", "PUT", err)).toBe(true);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) throw new TypeError("net::ERR_NETWORK_IO_SUSPENDED");
      return new Response(JSON.stringify({ code: "TOKEN_EXPIRED" }), { status: 401 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await api.updateNote("note-refresh-1", {
      title: "Wakeup Refresh",
      content: "trailing-marker-3",
      contentText: "trailing-marker-3",
      version: 7,
    });

    // 1 initial PUT (401) + 1 refresh attempt (network fail), NO blind 2nd PUT
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((res as { __offlineQueued?: boolean }).__offlineQueued).toBe(true);
    const queued = getQueue().find((item) => item.noteId === "note-refresh-1");
    expect(queued).toBeDefined();
    expect(queued?.body?.content).toBe("trailing-marker-3");
    // Credentials must remain preserved on transient refresh unavailability
    expect(localStorage.getItem("nowen-token")).toBe(expired);
    expect(localStorage.getItem("nowen-refresh-token")).toBe("refresh-1");
  });

  it("refreshes an expired JWT before reconnecting WebSocket after long sleep and wakes immediately on visibilitychange", async () => {
    vi.useFakeTimers();
    const nowSec = Math.floor(Date.now() / 1000);
    const expired = makeJwt({ userId: "u1", jti: "s1", tver: 1, exp: nowSec - 120 });
    const fresh = makeJwt({ userId: "u1", jti: "s1", tver: 1, exp: nowSec + 900 });

    localStorage.setItem("nowen-server-url", "https://notes.example.com");
    localStorage.setItem("nowen-token", expired);
    localStorage.setItem("nowen-refresh-token", "refresh-ws");
    vi.stubGlobal("WebSocket", MockSocket);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/auth/refresh")) {
        return Response.json({ token: fresh });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    realtime.connect();
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(MockSocket.all).toHaveLength(1);
    expect(MockSocket.all[0].url).toBe(`wss://notes.example.com/ws?token=${encodeURIComponent(fresh)}`);

    // Simulate socket closed during sleep, waiting in backoff, then tab becomes visible
    MockSocket.all[0].open();
    MockSocket.all[0].close();
    expect(MockSocket.all).toHaveLength(1);

    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);

    // Should wake up immediately instead of waiting for full reconnect backoff
    expect(MockSocket.all).toHaveLength(2);
  });

  it("DCC-002: preserves page-sent block patch body in offlineQueue knownBodies so reload after sleep does not create a spurious conflict", () => {
    forgetSeenBodies();
    const token = makeJwt({ userId: "u1", jti: "s1", tver: 1, exp: Math.floor(Date.now() / 1000) + 900 });
    localStorage.setItem("nowen-token", token);

    const noteId = "note-block-patch-sleep";
    const base = { id: noteId, title: "Title", content: "v2-base", contentFormat: "markdown", version: 2 };
    rememberServerBody(base);
    // Simulate a blockPatch sent at version 2 whose response was lost during sleep (server committed v3)
    rememberPageBody(noteId, { title: "Title", content: "v2-block-patch-committed", contentFormat: "markdown", version: 2 });

    // Fallback PUT carries newer local text and gets queued with sent:false due to RefreshUnavailableError
    enqueue({
      type: "updateNote",
      noteId,
      url: `/notes/${noteId}`,
      method: "PUT",
      body: { title: "Title", content: "v2-plus-more-edits", contentText: "v2-plus-more-edits", contentFormat: "markdown", version: 2 },
    }, { sent: false });

    // Simulate page reload wiping in-memory pageBodies
    forgetSeenBodies();

    const [queued] = getQueue().filter((item) => item.noteId === noteId);
    expect(queued).toBeDefined();
    expect(isBuiltOn(queued, { title: "Title", content: "v2-block-patch-committed", contentFormat: "markdown" })).toBe(true);
    expect(isBuiltOn(queued, { title: "Title", content: "other-device-edit", contentFormat: "markdown" })).toBe(false);
  });
});
