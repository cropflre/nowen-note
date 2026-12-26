import { describe, it, expect, vi } from "vitest";
import { getOfflineQueueStorageKey } from "../offlineScope";
import {
  buildServerUrl,
  inferBrowserServerBaseUrl,
  isLanServerHostname,
  isLoopbackServerHostname,
  isUnencryptedRemoteServerUrl,
  isValidServerUrl,
  normalizeServerBaseUrl,
  parseServerUrl,
} from "../serverUrl";

// =====================================================================
//  normalizeServerBaseUrl
// =====================================================================
describe("normalizeServerBaseUrl", () => {
  // --- 基本 URL ---
  it("保留完整 URL 不变", () => {
    expect(normalizeServerBaseUrl("https://fnos.net/user:3001")).toBe("https://fnos.net/user:3001");
  });

  it("去掉末尾斜杠", () => {
    expect(normalizeServerBaseUrl("https://fnos.net/user:3001/")).toBe("https://fnos.net/user:3001");
  });

  it("去掉末尾多层斜杠", () => {
    expect(normalizeServerBaseUrl("https://fnos.net/user:3001///")).toBe("https://fnos.net/user:3001");
  });

  // --- API 子路径剥离 ---
  it("剥离 /api/health 后缀", () => {
    expect(normalizeServerBaseUrl("https://fnos.net/user:3001/api/health")).toBe("https://fnos.net/user:3001");
  });

  it("剥离 /api/version 后缀", () => {
    expect(normalizeServerBaseUrl("https://fnos.net/user:3001/api/version")).toBe("https://fnos.net/user:3001");
  });

  it("剥离 /api/auth/login 后缀", () => {
    expect(normalizeServerBaseUrl("https://fnos.net/user:3001/api/auth/login")).toBe("https://fnos.net/user:3001");
  });

  it("剥离单独的 /api 后缀", () => {
    expect(normalizeServerBaseUrl("https://example.com/api")).toBe("https://example.com");
  });

  it("剥离 /api 带末尾斜杠", () => {
    expect(normalizeServerBaseUrl("https://example.com/api/")).toBe("https://example.com");
  });

  it("剥离无 path 前缀的 /api/health", () => {
    expect(normalizeServerBaseUrl("https://example.com/api/health")).toBe("https://example.com");
  });

  // --- 不误删 ---
  it("不误删 /api-gateway", () => {
    expect(normalizeServerBaseUrl("https://example.com/api-gateway")).toBe("https://example.com/api-gateway");
  });

  it("不误删 /my-api", () => {
    expect(normalizeServerBaseUrl("https://example.com/my-api")).toBe("https://example.com/my-api");
  });

  it("不误删 /user:3001", () => {
    expect(normalizeServerBaseUrl("https://fnos.net/user:3001")).toBe("https://fnos.net/user:3001");
  });

  it("不误删 /user:3001/dashboard", () => {
    expect(normalizeServerBaseUrl("https://fnos.net/user:3001/dashboard")).toBe("https://fnos.net/user:3001/dashboard");
  });

  // --- 纯 IP / host:port ---
  it("纯 IP 加默认 http", () => {
    expect(normalizeServerBaseUrl("192.168.1.10:3001")).toBe("http://192.168.1.10:3001");
  });

  it("纯域名加默认 http", () => {
    expect(normalizeServerBaseUrl("fnos.net/user:3001")).toBe("http://fnos.net/user:3001");
  });

  it("无端口 IP", () => {
    expect(normalizeServerBaseUrl("192.168.1.10")).toBe("http://192.168.1.10");
  });

  it("完整 http URL", () => {
    expect(normalizeServerBaseUrl("http://192.168.1.10:3001")).toBe("http://192.168.1.10:3001");
  });

  it("完整 https URL", () => {
    expect(normalizeServerBaseUrl("https://example.com")).toBe("https://example.com");
  });

  it("https 带端口", () => {
    expect(normalizeServerBaseUrl("https://example.com:3001")).toBe("https://example.com:3001");
  });

  // --- 非法输入 ---
  it("空字符串返回空", () => {
    expect(normalizeServerBaseUrl("")).toBe("");
  });

  it("null 返回空", () => {
    expect(normalizeServerBaseUrl(null)).toBe("");
  });

  it("undefined 返回空", () => {
    expect(normalizeServerBaseUrl(undefined)).toBe("");
  });

  it('"null" 字符串返回空', () => {
    expect(normalizeServerBaseUrl("null")).toBe("");
  });

  it('"file://" 返回空', () => {
    expect(normalizeServerBaseUrl("file://")).toBe("");
  });

  it('"file:///path" 返回空', () => {
    expect(normalizeServerBaseUrl("file:///C:/Users/test")).toBe("");
  });

  it("纯空白返回空", () => {
    expect(normalizeServerBaseUrl("   ")).toBe("");
  });

  // --- 带前后空白 ---
  it("trim 前后空白", () => {
    expect(normalizeServerBaseUrl("  https://fnos.net/user:3001  ")).toBe("https://fnos.net/user:3001");
  });
});

// =====================================================================
//  isValidServerUrl
// =====================================================================
describe("isValidServerUrl", () => {
  it("合法 URL 返回 true", () => {
    expect(isValidServerUrl("https://fnos.net/user:3001")).toBe(true);
  });

  it("非法值返回 false", () => {
    expect(isValidServerUrl("null")).toBe(false);
    expect(isValidServerUrl("")).toBe(false);
    expect(isValidServerUrl(null)).toBe(false);
    expect(isValidServerUrl("file://")).toBe(false);
  });
});

// =====================================================================
//  WebSocket URL 推导（验证从 serverBaseUrl 能正确拼出 ws URL）
// =====================================================================
describe("WebSocket URL from serverBaseUrl", () => {
  function toWsUrl(serverBaseUrl: string, token: string): string {
    const wsOrigin = serverBaseUrl.replace(/^http/, "ws");
    return `${wsOrigin}/ws?token=${encodeURIComponent(token)}`;
  }

  it("fnOS 反代路径", () => {
    expect(toWsUrl("https://fnos.net/user:3001", "abc123")).toBe(
      "wss://fnos.net/user:3001/ws?token=abc123"
    );
  });

  it("局域网 IP", () => {
    expect(toWsUrl("http://192.168.1.10:3001", "abc123")).toBe(
      "ws://192.168.1.10:3001/ws?token=abc123"
    );
  });

  it("无端口 https", () => {
    expect(toWsUrl("https://example.com", "abc123")).toBe(
      "wss://example.com/ws?token=abc123"
    );
  });
});

// =====================================================================
//  旧 API 向后兼容
// =====================================================================
describe("parseServerUrl (legacy)", () => {
  it("解析完整 URL 返回三段", () => {
    const parts = parseServerUrl("https://fnos.net:3001");
    expect(parts.protocol).toBe("https");
    expect(parts.host).toBe("fnos.net");
    expect(parts.port).toBe("3001");
  });

  it("无端口时 port 为空", () => {
    const parts = parseServerUrl("https://example.com");
    expect(parts.port).toBe("");
  });

  it("无 scheme 默认 http", () => {
    const parts = parseServerUrl("192.168.1.10:3001");
    expect(parts.protocol).toBe("http");
    expect(parts.host).toBe("192.168.1.10");
    expect(parts.port).toBe("3001");
  });
});

describe("buildServerUrl (legacy)", () => {
  it("拼接三段为 URL", () => {
    expect(buildServerUrl({ protocol: "https", host: "fnos.net", port: "3001", path: "" })).toBe("https://fnos.net:3001");
  });

  it("无端口时不拼", () => {
    expect(buildServerUrl({ protocol: "http", host: "192.168.1.10", port: "", path: "" })).toBe("http://192.168.1.10");
  });

  it("带 path 前缀", () => {
    expect(buildServerUrl({ protocol: "https", host: "fnos.net", port: "", path: "/user:3001" })).toBe("https://fnos.net/user:3001");
  });
});

describe("API endpoint construction", () => {
  it("为外部 HTTP 服务正确拼出 /api/health", () => {
    const baseUrl = normalizeServerBaseUrl("http://note.nowen.cn");
    expect(`${baseUrl}/api/health`).toBe("http://note.nowen.cn/api/health");
  });
});

describe("inferBrowserServerBaseUrl", () => {
  it("keeps OAuth consent login requests on the root API", () => {
    expect(inferBrowserServerBaseUrl({ protocol: "https:", origin: "https://note.test", pathname: "/mcp-consent" })).toBe("");
  });

  it.each([
    ["/notes/9d38f1e8-1d49-4327-b576-3decdeae51da", ""],
    ["/notes/onboarding-v1-welcome/", ""],
    ["/notes/%E7%AC%94%E8%AE%B0", ""],
    ["/mindmaps/demo", ""],
    ["/sheets/demo", ""],
    ["/excel/demo", ""],
    ["/trash", ""],
    ["/favorites", ""],
    ["/finance", ""],
    ["/diary", ""],
    ["/tasks", ""],
    ["/files", ""],
    ["/shares", ""],
    ["/ai-chat", ""],
    ["/nowen/notes/demo", "https://notes.example.com/nowen"],
    ["/nowen/mindmaps/demo", "https://notes.example.com/nowen"],
    ["/nowen/sheets/demo", "https://notes.example.com/nowen"],
    ["/nowen/excel/demo", "https://notes.example.com/nowen"],
    ["/nowen/trash/", "https://notes.example.com/nowen"],
    ["/nowen/favorites/", "https://notes.example.com/nowen"],
    ["/nowen/finance", "https://notes.example.com/nowen"],
    ["/nowen/diary", "https://notes.example.com/nowen"],
    ["/nowen/tasks/", "https://notes.example.com/nowen"],
    ["/nowen/files", "https://notes.example.com/nowen"],
    ["/nowen/shares", "https://notes.example.com/nowen"],
    ["/nowen/ai-chat", "https://notes.example.com/nowen"],
    ["/user:3001/notes/demo", "https://notes.example.com/user:3001"],
    ["/user:3001/tasks", "https://notes.example.com/user:3001"],
  ])("应用路由 %s 不会混入服务器部署前缀", (pathname, expected) => {
    expect(inferBrowserServerBaseUrl({
      protocol: "https:",
      origin: "https://notes.example.com",
      pathname,
    })).toBe(expected);
  });

  it.each([
    ["/issues", ""],
    ["/issues/", ""],
    ["/issues/04d9d743-2888-4f08-a71f-4463e1d825ac", ""],
    ["/nowen/issues", "https://notes.example.com/nowen"],
    ["/nowen/issues/demo-issue/", "https://notes.example.com/nowen"],
    ["/user:3001/issues/demo-issue", "https://notes.example.com/user:3001"],
  ])("议题路由 %s 不会混入 API 服务器前缀", (pathname, expected) => {
    expect(inferBrowserServerBaseUrl({
      protocol: "https:",
      origin: "https://notes.example.com",
      pathname,
    })).toBe(expected);
  });

  it("不会把公共空间路由误判为服务器路径前缀", () => {
    expect(inferBrowserServerBaseUrl({
      protocol: "https:",
      origin: "https://notes.example.com",
      pathname: "/public",
    })).toBe("");
  });

  it("不会把公共知识库 token 误判为服务器路径前缀", () => {
    expect(inferBrowserServerBaseUrl({
      protocol: "https:",
      origin: "https://notes.example.com",
      pathname: "/public/zQpvkHFX2h7-XSMJTFC8_CEWKQ8A5teOsaKC5SRmF80",
    })).toBe("");
  });

  it("保留公共知识库路由之前的反向代理路径前缀", () => {
    expect(inferBrowserServerBaseUrl({
      protocol: "https:",
      origin: "https://notes.example.com",
      pathname: "/nowen/public/demo-token",
    })).toBe("https://notes.example.com/nowen");
  });
});



describe("IPv6 server URL support", () => {
  const ipv6 = "240e:35c:41f:4c00::1d0";

  it("normalizes a bare IPv6 literal with brackets", () => {
    expect(normalizeServerBaseUrl(ipv6)).toBe(`http://[${ipv6}]`);
  });

  it("preserves bracketed IPv6 and an explicit port", () => {
    expect(normalizeServerBaseUrl(`[${ipv6}]:3001`)).toBe(`http://[${ipv6}]:3001`);
    expect(normalizeServerBaseUrl(`https://[${ipv6}]:3443`)).toBe(`https://[${ipv6}]:3443`);
  });

  it("repairs a full URL containing an unbracketed IPv6 literal", () => {
    expect(normalizeServerBaseUrl(`http://${ipv6}`)).toBe(`http://[${ipv6}]`);
  });

  it("removes a copied /128 CIDR suffix instead of treating it as a path", () => {
    expect(normalizeServerBaseUrl(`${ipv6}/128`)).toBe(`http://[${ipv6}]`);
    expect(normalizeServerBaseUrl(`http://[${ipv6}]/128`)).toBe(`http://[${ipv6}]`);
  });

  it("rejects invalid IPv6 CIDR prefix lengths", () => {
    expect(normalizeServerBaseUrl(`${ipv6}/129`)).toBe("");
  });

  it("round-trips IPv6 through parse and build", () => {
    const parsed = parseServerUrl(`http://[${ipv6}]:3001/api/health`);
    expect(parsed).toEqual({
      protocol: "http",
      host: `[${ipv6}]`,
      port: "3001",
      path: "",
    });
    expect(buildServerUrl(parsed)).toBe(`http://[${ipv6}]:3001`);
  });

  it("builds a standards-compliant URL from an unbracketed IPv6 host field", () => {
    expect(buildServerUrl({ protocol: "http", host: ipv6, port: "3001", path: "" }))
      .toBe(`http://[${ipv6}]:3001`);
  });

  it("builds API and WebSocket endpoints without losing IPv6 brackets", () => {
    const base = normalizeServerBaseUrl(`http://[${ipv6}]:3001`);
    expect(`${base}/api/health`).toBe(`http://[${ipv6}]:3001/api/health`);
    expect(`${base.replace(/^http/, "ws")}/ws?token=abc`)
      .toBe(`ws://[${ipv6}]:3001/ws?token=abc`);
  });

  it("recognizes both browser variants of IPv6 loopback hostname", () => {
    expect(isLoopbackServerHostname("::1")).toBe(true);
    expect(isLoopbackServerHostname("[::1]")).toBe(true);
    expect(isLoopbackServerHostname(ipv6)).toBe(false);
  });

  it("distinguishes LAN hosts from public server addresses", () => {
    expect(isLanServerHostname("127.0.0.1")).toBe(true);
    expect(isLanServerHostname("192.168.1.20")).toBe(true);
    expect(isLanServerHostname("172.20.0.5")).toBe(true);
    expect(isLanServerHostname("nas.local")).toBe(true);
    expect(isLanServerHostname("nowen-note")).toBe(true);
    expect(isLanServerHostname("[fd12:3456::1]")).toBe(true);
    expect(isLanServerHostname("note.nowen.cn")).toBe(false);
    expect(isLanServerHostname("8.8.8.8")).toBe(false);
    expect(isLanServerHostname("240e:1234::1")).toBe(false);
  });
});

// =====================================================================
//  isUnencryptedRemoteServerUrl
// =====================================================================
describe("isUnencryptedRemoteServerUrl", () => {
  it.each([
    "http://192.168.1.10:3001",
    "http://nas:3001",
    "http://note.example.com/nowen",
    "http://[240e:3a1:4c8f::1]:3001",
  ])("明文 HTTP 连到其他设备：%s", (url) => {
    expect(isUnencryptedRemoteServerUrl(url)).toBe(true);
  });

  it.each([
    "https://note.example.com",
    "https://192.168.1.10",
    "http://localhost:3001",
    "http://127.0.0.1:3001",
    "http://[::1]:3001",
    "http://nowen.localhost:5173",
    "",
    null,
    "192.168.1.10:3001",
  ])("加密、本机或无法解析的地址不算：%s", (url) => {
    expect(isUnencryptedRemoteServerUrl(url)).toBe(false);
  });
});


describe("partial Native / SSR window bootstrap", () => {
  it("does not misclassify missing window.location as a network failure", () => {
    vi.stubGlobal("window", new EventTarget());
    try {
      expect(() => getOfflineQueueStorageKey()).not.toThrow();
      expect(getOfflineQueueStorageKey()).toContain("same-origin");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
