import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import { resolveDesktopAccountDisplay } from "@/lib/desktopAccountDisplay";
import zhCN from "@/i18n/locales/zh-CN.json";
import zhTW from "@/i18n/locales/zh-TW.json";
import en from "@/i18n/locales/en.json";
import ja from "@/i18n/locales/ja.json";
import ko from "@/i18n/locales/ko.json";

function makeTranslator(dict: Record<string, any>): TFunction {
  return ((key: string, params?: Record<string, unknown>) => {
    let value: any = dict;
    for (const part of key.split(".")) {
      value = value?.[part];
    }
    if (typeof value !== "string") return key;
    if (!params) return value;
    return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name] ?? ""));
  }) as unknown as TFunction;
}

const tZh = makeTranslator(zhCN);

describe("resolveDesktopAccountDisplay", () => {
  it("非桌面环境返回 null", () => {
    expect(resolveDesktopAccountDisplay({
      isDesktop: false,
      serverUrl: "https://nas.example.com",
      username: "zhangsan",
    }, tZh)).toBeNull();
  });

  it("未连接服务器时显示「本地模式」且不露出 desktop", () => {
    const model = resolveDesktopAccountDisplay({
      isDesktop: true,
      serverUrl: "http://127.0.0.1:57892",
      username: "desktop",
      online: true,
      syncSettings: {
        mode: "device-only",
        activeProfile: null,
        authorized: false,
        authorizationState: "missing",
        engineRunning: false,
      },
    }, tZh);
    expect(model).toMatchObject({
      kind: "local-only",
      accountHandle: null,
      label: "本地模式",
      statusLabel: "本地模式",
      serverLabel: null,
      isIndependentLibrary: false,
      isManagedDesktop: true,
    });
    expect(model?.label).not.toContain("desktop");
  });

  it("已连接 NAS 同步时优先显示「@zhangsan · 本地同步」", () => {
    const model = resolveDesktopAccountDisplay({
      isDesktop: true,
      serverUrl: "http://127.0.0.1:57892",
      username: "desktop",
      online: true,
      syncSettings: {
        mode: "server",
        activeProfile: {
          id: "p1",
          name: "@zhangsan",
          serverUrl: "https://nas.example.com",
          remoteUserId: "u-1",
          enabled: true,
        },
        authorized: true,
        authorizationState: "ready",
        engineRunning: true,
        engineState: "idle",
        lastError: null,
      },
    }, tZh);
    expect(model).toMatchObject({
      kind: "local-sync",
      accountHandle: "@zhangsan",
      label: "@zhangsan · 本地同步",
      statusLabel: "本地同步",
      serverLabel: "nas.example.com",
      isManagedDesktop: true,
    });
  });

  it("NAS 暂时离线（断网或引擎 offline / NETWORK_UNAVAILABLE）时诚实显示「@zhangsan · 离线使用」", () => {
    const byNavigatorOffline = resolveDesktopAccountDisplay({
      isDesktop: true,
      serverUrl: "http://127.0.0.1:57892",
      username: "desktop",
      online: false,
      syncSettings: {
        mode: "server",
        activeProfile: {
          id: "p1",
          name: "@zhangsan",
          serverUrl: "https://nas.example.com",
          remoteUserId: "u-1",
          enabled: true,
        },
        authorized: true,
        authorizationState: "ready",
        engineRunning: true,
        engineState: "idle",
        lastError: null,
      },
    }, tZh);
    expect(byNavigatorOffline?.kind).toBe("local-offline");
    expect(byNavigatorOffline?.label).toBe("@zhangsan · 离线使用");

    const byEngineOffline = resolveDesktopAccountDisplay({
      isDesktop: true,
      serverUrl: "http://127.0.0.1:57892",
      username: "desktop",
      online: true,
      syncSettings: {
        mode: "server",
        activeProfile: {
          id: "p1",
          name: "@zhangsan",
          serverUrl: "https://nas.example.com",
          remoteUserId: "u-1",
          enabled: true,
        },
        authorized: true,
        authorizationState: "ready",
        engineRunning: true,
        engineState: "offline",
        lastError: "NETWORK_UNAVAILABLE",
      },
    }, tZh);
    expect(byEngineOffline?.kind).toBe("local-offline");
    expect(byEngineOffline?.label).toBe("@zhangsan · 离线使用");
  });

  it("在线直连远端服务器时显示「@zhangsan · 在线模式」", () => {
    const model = resolveDesktopAccountDisplay({
      isDesktop: true,
      serverUrl: "https://nas.example.com:8443",
      username: "zhangsan",
      online: true,
    }, tZh);
    expect(model).toMatchObject({
      kind: "online-direct",
      accountHandle: "@zhangsan",
      label: "@zhangsan · 在线模式",
      statusLabel: "在线模式",
      serverLabel: "nas.example.com:8443",
      isManagedDesktop: false,
    });
  });

  it("授权过期或同步异常时不误报为正常同步", () => {
    const expired = resolveDesktopAccountDisplay({
      isDesktop: true,
      serverUrl: "http://127.0.0.1:57892",
      username: "desktop",
      online: true,
      syncSettings: {
        mode: "server",
        activeProfile: {
          id: "p1",
          name: "@zhangsan",
          serverUrl: "https://nas.example.com",
          remoteUserId: "u-1",
          enabled: true,
        },
        authorized: false,
        authorizationState: "expired",
        engineRunning: true,
        engineState: "error",
        lastError: "AUTH_EXPIRED",
      },
    }, tZh);
    expect(expired?.kind).toBe("local-auth-expired");
    expect(expired?.label).toBe("@zhangsan · 需重新登录");

    const errored = resolveDesktopAccountDisplay({
      isDesktop: true,
      serverUrl: "http://127.0.0.1:57892",
      username: "desktop",
      online: true,
      syncSettings: {
        mode: "server",
        activeProfile: {
          id: "p1",
          name: "@zhangsan",
          serverUrl: "https://nas.example.com",
          remoteUserId: "u-1",
          enabled: true,
        },
        authorized: true,
        authorizationState: "ready",
        engineRunning: true,
        engineState: "error",
        lastError: "DATA_STRUCTURE",
      },
    }, tZh);
    expect(errored?.kind).toBe("local-sync-error");
    expect(errored?.label).toBe("@zhangsan · 同步异常");
  });

  it("独立本地库展示对应 NAS 账号与独立库标识", () => {
    const model = resolveDesktopAccountDisplay({
      isDesktop: true,
      serverUrl: "http://127.0.0.1:57892",
      username: "desktop",
      online: true,
      syncSettings: {
        mode: "server",
        activeProfile: {
          id: "p2",
          name: "nas.example.com",
          serverUrl: "https://nas.example.com",
          remoteUserId: "u-2",
          enabled: true,
        },
        authorized: true,
        authorizationState: "ready",
        engineRunning: true,
      },
      activeLibrary: {
        id: "a".repeat(64),
        username: "lisi",
        serverUrl: "https://nas.example.com",
      },
    }, tZh);
    expect(model).toMatchObject({
      kind: "local-sync",
      accountHandle: "@lisi",
      label: "@lisi · 本地同步",
      isIndependentLibrary: true,
      libraryLabel: "@lisi · 独立本地库",
    });
  });

  it("五种语言包中的 desktopSyncPanel.accountDisplay 键和占位符完全一致", () => {
    const locales = { "zh-CN": zhCN, "zh-TW": zhTW, en, ja, ko };
    const reference = zhCN.desktopSyncPanel.accountDisplay as Record<string, string>;
    for (const [lang, messages] of Object.entries(locales)) {
      const current = (messages as any).desktopSyncPanel.accountDisplay as Record<string, string>;
      expect(Object.keys(current), lang).toEqual(Object.keys(reference));
      for (const key of Object.keys(reference)) {
        expect(current[key], `${lang}.${key}`).toMatch(/\S/);
        expect(current[key].match(/\{\{[^}]+\}\}/g)?.sort() ?? [])
          .toEqual(reference[key].match(/\{\{[^}]+\}\}/g)?.sort() ?? []);
      }
    }
  });
});
