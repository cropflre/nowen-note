import { describe, expect, it } from "vitest";
import { resolveMobileSyncState, type MobileSyncInput } from "../mobileSyncState";

const good: MobileSyncInput = {
  enabled: true, authExpired: false, online: true, conflicts: 0, failedUploads: 0, pendingChanges: 0, pendingUploads: 0,
  lastError: null, lastSyncAt: "2026-12-21T00:00:00Z", bootstrap: null,
};
const state = (extra: Partial<MobileSyncInput> = {}) => resolveMobileSyncState({ ...good, ...extra });

describe("手机同步状态的统一判断", () => {
  it.each([
    [{ enabled: false }, "localOnly", null],
    [{ authExpired: true }, "authExpired", "login"],
    [{ conflicts: 2 }, "conflicts", "view"],
    [{ failedUploads: 3 }, "uploadsFailed", "view"],
    [{ online: false, pendingChanges: 1 }, "offline", null],
    [{ lastError: "NETWORK_UNAVAILABLE" }, "unreachable", "retry"],
    [{ lastError: "SERVER_ERROR" }, "problem", "view"],
    [{ lastSyncAt: null }, "firstSync", null],
    [{ pendingChanges: 1 }, "syncing", null],
    [{}, "synced", null],
  ] as Array<[Partial<MobileSyncInput>, string, string | null]>)("%o 显示为 %s", (input, kind, action) => {
    expect(state(input)).toMatchObject({ kind, action });
  });

  it("DCC-011: 同时出现多种情况时，先说用户必须处理的", () => {
    const everything: Partial<MobileSyncInput> = {
      enabled: false, authExpired: true, conflicts: 1, failedUploads: 1, online: false, pendingChanges: 4, pendingUploads: 1, lastError: "NETWORK_UNAVAILABLE", lastSyncAt: null,
    };
    expect(state(everything).kind).toBe("localOnly");
    expect(state({ ...everything, enabled: true }).kind).toBe("authExpired");
    expect(state({ ...everything, enabled: true, authExpired: false }).kind).toBe("conflicts");
    expect(state({ ...everything, enabled: true, authExpired: false, conflicts: 0 }).kind).toBe("uploadsFailed");
    const waiting = { ...everything, enabled: true, authExpired: false, conflicts: 0, failedUploads: 0 };
    expect(state(waiting)).toMatchObject({ kind: "offline", values: { count: 5 } });
    expect(state({ ...waiting, online: true }).kind).toBe("unreachable");
    expect(state({ ...waiting, online: true, lastError: "SERVER_ERROR" }).kind).toBe("problem");
    expect(state({ ...waiting, online: true, lastError: null }).kind).toBe("firstSync");
  });

  it("DCC-011: 还有修改或附件没传完，或者从没成功同步过，都不能显示已同步", () => {
    expect(state({ pendingUploads: 1 })).toMatchObject({ kind: "syncing", values: { count: 1 } });
    expect(state({ pendingChanges: 2, pendingUploads: 1 })).toMatchObject({ kind: "syncing", values: { count: 3 } });
    expect(state({ lastSyncAt: null }).kind).not.toBe("synced");
    expect(state({ bootstrap: { phase: "downloading", notes: 1, total: 9 } }).kind).toBe("firstSync");
  });

  it("首次下载有总数显示进度，没有总数只显示已下载，中断后不留旧数字", () => {
    expect(state({ lastSyncAt: null, bootstrap: { phase: "downloading", notes: 1200, total: 3400 } })).toMatchObject({ text: "downloading", values: { notes: 1200, total: 3400 } });
    expect(state({ lastSyncAt: null, bootstrap: { phase: "downloading", notes: 1200, total: null } })).toMatchObject({ text: "downloaded", values: { notes: 1200 } });
    for (const input of [{ online: false }, { lastError: "NETWORK_UNAVAILABLE" }]) {
      expect(state({ ...input, lastSyncAt: null, bootstrap: { phase: "interrupted" } })).toMatchObject({ text: "firstInterrupted", values: {} });
    }
  });
});
