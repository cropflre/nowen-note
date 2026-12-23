import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sharingApi } from "../api/sharing";
import { clearAuthTokens, storeAuthTokens } from "../authSession";

// 分享接口可能同时用到两种凭证：Authorization 是用密码换来的访问令牌，X-Login-Token 是登录令牌，不能互相覆盖。
const loginToken = (iat: number) => `e30.${btoa(JSON.stringify({ userId: "visitor", jti: "login", iat, tver: 1 }))}.signature`;
const edit = { title: "标题", content: "正文", contentText: "正文", version: 1, guestName: "访客" };

let transport: ReturnType<typeof vi.fn>;
const sent = () => transport.mock.calls.map(([url, init]) => {
  const headers = new Headers(init?.headers);
  return { path: new URL(String(url), "https://nas.example").pathname, authorization: headers.get("Authorization"), login: headers.get("X-Login-Token"), body: init?.body };
});

beforeEach(() => {
  localStorage.clear();
  storeAuthTokens({ token: loginToken(1), refreshToken: "refresh" });
  transport = vi.fn().mockImplementation(async () => new Response("{}"));
  vi.stubGlobal("fetch", transport);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("分享接口的登录令牌和访问令牌", () => {
  it("已登录的浏览器访问密码分享时，访问令牌不会被登录令牌替换", async () => {
    await sharingApi.getSharedContent("share", "share-access");
    await sharingApi.pollSharedNote("share", "share-access");
    await sharingApi.getSharedComments("share", "share-access");
    await sharingApi.addSharedComment("share", { content: "评论", guestName: "访客" }, "share-access");
    await sharingApi.updateSharedContent("share", edit, "share-access");
    expect(sent()).toHaveLength(5);
    // 不需要登录的请求不带账号凭证。
    for (const request of sent()) expect(request).toMatchObject({ authorization: "Bearer share-access", login: null });
  });

  it("需登录的编辑带上登录令牌，访问令牌保持原样", async () => {
    await sharingApi.updateSharedContent("share", edit, "share-access", true);
    await sharingApi.updateSharedContent("share", edit, undefined, true);
    expect(sent()).toMatchObject([
      { authorization: "Bearer share-access", login: loginToken(1) },
      { authorization: null, login: loginToken(1) },
    ]);
  });

  it("登录令牌过期时续期，并用新令牌重试一次", async () => {
    transport.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/auth/refresh")) return new Response(JSON.stringify({ token: loginToken(2) }));
      const current = new Headers(init?.headers).get("X-Login-Token") === loginToken(2);
      return new Response(JSON.stringify(current ? { version: 2 } : { error: "登录已失效", code: "LOGIN_REQUIRED" }), { status: current ? 200 : 401 });
    });
    await expect(sharingApi.updateSharedContent("share", edit, "share-access", true)).resolves.toMatchObject({ version: 2 });
    const [first, refresh, retry, ...rest] = sent();
    expect(refresh.path).toMatch(/\/auth\/refresh$/);
    expect(first).toMatchObject({ authorization: "Bearer share-access", login: loginToken(1) });
    expect(retry).toMatchObject({ authorization: "Bearer share-access", login: loginToken(2), body: first.body });
    expect(rest).toEqual([]);
  });

  it("没有登录时交给服务端判断，不带空令牌", async () => {
    clearAuthTokens();
    transport.mockResolvedValue(new Response(JSON.stringify({ error: "此分享需登录后才能编辑", code: "LOGIN_REQUIRED" }), { status: 401 }));
    await expect(sharingApi.updateSharedContent("share", edit, undefined, true)).rejects.toMatchObject({ code: "LOGIN_REQUIRED", status: 401 });
    expect(sent()).toMatchObject([{ authorization: null, login: null }]);
  });

  it("访问令牌失效时不动登录状态", async () => {
    transport.mockResolvedValue(new Response(JSON.stringify({ error: "分享访问令牌无效或已过期" }), { status: 401 }));
    await expect(sharingApi.getSharedContent("share", "share-access")).rejects.toThrow("分享访问令牌无效或已过期");
    expect(transport).toHaveBeenCalledOnce();
    expect(localStorage.getItem("nowen-token")).toBe(loginToken(1));
  });
});
