import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchWithAuthRefresh, refreshAccessToken, storeAuthTokens } from "../authSession";

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  storeAuthTokens({ token: "old-access", refreshToken: "refresh" });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("login refresh over remote gateways", () => {
  it("DCC-006: Cloudflare backs off failed refreshes without blocking a new session", async () => {
    vi.stubEnv("VITE_NOWEN_CLOUDFLARE", "1");
    const transport = vi.fn().mockImplementation(async () => new Response(null, {
      status: 503, headers: { "Retry-After": "300" },
    }));
    vi.stubGlobal("fetch", transport);
    const refresh = () => refreshAccessToken("/api");
    await expect(refresh()).rejects.toMatchObject({ retryAfterMs: 300_000 });
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(refresh()).rejects.toMatchObject({ retryAfterMs: 240_000 });
    expect(transport).toHaveBeenCalledOnce();
    expect(localStorage.getItem("nowen-refresh-token")).toBe("refresh");
    storeAuthTokens({ token: "another", refreshToken: "another-refresh" });
    transport.mockResolvedValueOnce(Response.json({ token: "renewed" }));
    await expect(refresh()).resolves.toBe("renewed");
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("bounds a stalled refresh, keeps credentials and permits a new attempt", async () => {
    const transport = vi.fn().mockImplementation(() => new Promise(() => {}));
    vi.stubGlobal("fetch", transport);
    const pending = refreshAccessToken("https://nas.example/api");
    const rejection = expect(pending).rejects.toMatchObject({ name: "RefreshUnavailableError" });
    await vi.advanceTimersByTimeAsync(8_000);
    await rejection;
    expect(localStorage.getItem("nowen-token")).toBe("old-access");
    expect(localStorage.getItem("nowen-refresh-token")).toBe("refresh");
    expect(transport.mock.calls[0][1].signal.aborted).toBe(true);
    transport.mockResolvedValueOnce(new Response(JSON.stringify({ token: "new-access" })));
    await expect(refreshAccessToken("https://nas.example/api")).resolves.toBe("new-access");
  });

  it("also bounds a stalled response body", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: () => new Promise(() => {}) }));
    const rejection = expect(refreshAccessToken("https://nas.example/body/api"))
      .rejects.toMatchObject({ name: "RefreshUnavailableError" });
    await vi.advanceTimersByTimeAsync(8_000);
    await rejection;
    expect(localStorage.getItem("nowen-token")).toBe("old-access");
  });

  it("does not persist a response arriving after the timeout", async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => new Promise<Response>((done) => { resolve = done; })));
    const rejection = expect(refreshAccessToken("https://nas.example/late/api"))
      .rejects.toMatchObject({ name: "RefreshUnavailableError" });
    await vi.advanceTimersByTimeAsync(8_000);
    await rejection;
    resolve(new Response(JSON.stringify({ token: "late-access" })));
    await vi.advanceTimersByTimeAsync(0);
    expect(localStorage.getItem("nowen-token")).toBe("old-access");
  });

  it("does not turn a timed-out refresh into a terminal 401 or retry the original request", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => new Promise(() => {})));
    const request = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
    const rejection = expect(fetchWithAuthRefresh("https://nas.example/verify/api/me", {
      headers: { Authorization: "Bearer old-access" },
    }, "https://nas.example/verify/api", request)).rejects.toMatchObject({ name: "RefreshUnavailableError" });
    await vi.advanceTimersByTimeAsync(8_000);
    await rejection;
    expect(request).toHaveBeenCalledOnce();
    expect(localStorage.getItem("nowen-token")).toBe("old-access");
  });

  it("continues to clear credentials on a definitive refresh rejection", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
    await expect(refreshAccessToken("https://nas.example/rejected/api")).rejects.toThrow("登录续期失败");
    expect(localStorage.getItem("nowen-token")).toBeNull();
    expect(localStorage.getItem("nowen-refresh-token")).toBeNull();
  });

  it("coalesces concurrent successful refreshes and releases the timeout timer", async () => {
    const transport = vi.fn().mockResolvedValue(new Response(JSON.stringify({ token: "new-access" })));
    vi.stubGlobal("fetch", transport);
    await expect(Promise.all([
      refreshAccessToken("https://nas.example/shared/api"), refreshAccessToken("https://nas.example/shared/api"),
    ])).resolves.toEqual(["new-access", "new-access"]);
    expect(transport).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(transport.mock.calls[0][1].signal.aborted).toBe(false);
  });
});

describe("account changes during authentication retries", () => {
  const token = (userId: string) => `e30.${btoa(JSON.stringify({ userId }))}.signature`;
  it("never replays an old write body using the next account's token", async () => {
    storeAuthTokens({ token: token("account-a"), refreshToken: "refresh-a" });
    const request = vi.fn().mockImplementation(async () => {
      storeAuthTokens({ token: token("account-b"), refreshToken: "refresh-b" });
      return new Response(null, { status: 401 });
    });
    const response = await fetchWithAuthRefresh("https://nas.example/api/notes", {
      method: "POST", headers: { Authorization: `Bearer ${token("account-a")}` }, body: "private idea",
    }, "https://nas.example/api", request);
    expect(response.status).toBe(401);
    expect(request).toHaveBeenCalledOnce();
    expect(localStorage.getItem("nowen-token")).toBe(token("account-b"));
  });
  it("DCC-006: retries a write after token renewal only within the original session", async () => {
    const loginToken = (jti: string, iat: number) => `e30.${btoa(JSON.stringify({ userId: "account-a", jti, iat, tver: 1 }))}.signature`;
    const original = loginToken("first-login", 1);
    for (const [next, status] of [[loginToken("first-login", 2), 200], [loginToken("new-login", 2), 401]] as const) {
      storeAuthTokens({ token: original, refreshToken: "first-refresh" });
      const request = vi.fn().mockImplementationOnce(async () => {
        storeAuthTokens({ token: next, refreshToken: "current-refresh" });
        return new Response(null, { status: 401 });
      }).mockResolvedValue(new Response(null, { status: 200 }));
      const response = await fetchWithAuthRefresh("https://nas.example/api/tasks", {
        method: "POST", headers: { Authorization: `Bearer ${original}` }, body: '{"title":"pending task"}',
      }, "https://nas.example/api", request);
      expect(response.status).toBe(status);
      expect(request).toHaveBeenCalledTimes(status === 200 ? 2 : 1);
      expect(localStorage.getItem("nowen-token")).toBe(next);
    }
  });
  it("does not replace or clear a new account with a late refresh result", async () => {
    for (const status of [200, 401]) {
      storeAuthTokens({ token: token("account-a"), refreshToken: "refresh-a" });
      let finish!: (response: Response) => void;
      vi.stubGlobal("fetch", vi.fn().mockImplementation(() => new Promise<Response>(resolve => { finish = resolve; })));
      const pending = refreshAccessToken(`https://nas.example/switch-${status}/api`);
      storeAuthTokens({ token: token("account-b"), refreshToken: "refresh-b" });
      finish(new Response(status === 200 ? JSON.stringify({ token: token("account-a") }) : null, { status }));
      await pending.catch(() => null);
      expect(localStorage.getItem("nowen-token")).toBe(token("account-b"));
      expect(localStorage.getItem("nowen-refresh-token")).toBe("refresh-b");
    }
  });
});
