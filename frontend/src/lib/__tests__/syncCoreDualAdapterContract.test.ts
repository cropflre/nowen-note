import { describe, expect, it } from "vitest";
import {
  classifySyncFailure,
  computeCappedBackoffMs,
  decideNoteSyncAction,
  isCoreSyncEntityType,
  normalizeSyncedNoteType,
  stableSyncPayload,
  type SyncNoteSnapshot,
} from "@/lib/syncCoreContract";

/**
 * 双适配器契约测试（E08）：
 * 使用同一组同步场景分别驱动模拟的 Web（IndexedDB 风格）与 Native/Desktop（SQLite 风格）适配器，
 * 验证完全一致的收敛结果、冲突双份保留、错误重试策略与跨账号隔离。
 */
interface SyncAdapterHarness {
  name: string;
  activeAccountId: string;
  readNote(noteId: string): SyncNoteSnapshot | null;
  writeNote(note: SyncNoteSnapshot): void;
  hasPending(noteId: string): boolean;
  setPending(noteId: string, pending: boolean): void;
  recordConflict(local: SyncNoteSnapshot, remote: SyncNoteSnapshot): void;
  conflicts: Array<{ local: SyncNoteSnapshot; remote: SyncNoteSnapshot }>;
}

function createMemoryAdapter(name: string, activeAccountId: string): SyncAdapterHarness {
  const store = new Map<string, SyncNoteSnapshot>();
  const pending = new Set<string>();
  const conflicts: Array<{ local: SyncNoteSnapshot; remote: SyncNoteSnapshot }> = [];
  return {
    name,
    activeAccountId,
    readNote: (id) => store.get(id) ?? null,
    writeNote: (note) => { store.set(note.noteId, { ...note }); },
    hasPending: (id) => pending.has(id),
    setPending: (id, flag) => { if (flag) pending.add(id); else pending.delete(id); },
    recordConflict: (local, remote) => { conflicts.push({ local: { ...local }, remote: { ...remote } }); },
    conflicts,
  };
}

function applyRemoteEvent(
  adapter: SyncAdapterHarness,
  remote: SyncNoteSnapshot,
  isConfirmedOwnEcho = false,
) {
  const local = adapter.readNote(remote.noteId);
  const decision = decideNoteSyncAction({
    activeAccountId: adapter.activeAccountId,
    local,
    remote,
    hasLocalPendingMutation: adapter.hasPending(remote.noteId),
    isConfirmedOwnEcho,
  });
  if (decision.action === "apply_remote") {
    adapter.writeNote(remote);
    adapter.setPending(remote.noteId, false);
  } else if (decision.action === "record_conflict_preserve_both" && local) {
    adapter.recordConflict(local, remote);
  }
  return decision;
}

describe("E08 跨端 Local-first 同步核心双适配器契约", () => {
  it("Web 与 Native/Desktop 适配器对相同事件序列收敛出完全一致的业务状态与冲突记录", () => {
    const web = createMemoryAdapter("web-indexeddb", "acct-a");
    const native = createMemoryAdapter("native-sqlite", "acct-a");

    for (const adapter of [web, native]) {
      // 1. 首次拉取远端笔记
      const remoteV1: SyncNoteSnapshot = {
        accountId: "acct-a",
        noteId: "n-1",
        title: "周报",
        content: "第一版",
        contentFormat: "markdown",
        version: 1,
      };
      expect(applyRemoteEvent(adapter, remoteV1).action).toBe("apply_remote");

      // 2. 本机离线编辑待推，但收到自己之前已确认的回声 -> 保留本机新修改待推
      adapter.writeNote({ ...remoteV1, content: "本机离线新写", version: 2 });
      adapter.setPending("n-1", true);
      expect(applyRemoteEvent(adapter, remoteV1, true).action).toBe("keep_local_dirty_push");

      // 3. 远端推进到 version 3 且正文不同 -> 并发冲突，保留双份不互相静默覆盖
      const remoteV3: SyncNoteSnapshot = {
        ...remoteV1,
        content: "另一台设备修改",
        version: 3,
      };
      expect(applyRemoteEvent(adapter, remoteV3).action).toBe("record_conflict_preserve_both");

      // 4. 跨账号事件 -> 强制拒绝，绝不污染当前账号本地库
      const otherAcct: SyncNoteSnapshot = {
        accountId: "acct-b",
        noteId: "n-1",
        title: "他人的笔记",
        content: "机密",
        contentFormat: "markdown",
        version: 99,
      };
      expect(applyRemoteEvent(adapter, otherAcct).action).toBe("reject_cross_account");
    }

    expect(web.readNote("n-1")).toEqual(native.readNote("n-1"));
    expect(web.readNote("n-1")?.content).toBe("本机离线新写");
    expect(web.conflicts).toEqual(native.conflicts);
    expect(web.conflicts).toHaveLength(1);
    expect(web.conflicts[0].remote.content).toBe("另一台设备修改");
  });

  it("统一错误分类覆盖 401/403/409/413/429/5xx/断网/磁盘满且退避有上限", () => {
    expect(classifySyncFailure({ status: 401 })).toMatchObject({ category: "auth", retryable: false, requiresReauth: true });
    expect(classifySyncFailure({ status: 403 })).toMatchObject({ category: "forbidden", retryable: false, requiresReauth: false });
    expect(classifySyncFailure({ status: 409 })).toMatchObject({ category: "conflict", retryable: false });
    expect(classifySyncFailure({ status: 413 })).toMatchObject({ category: "payload_too_large", retryable: false });
    expect(classifySyncFailure({ storageFull: true })).toMatchObject({ category: "storage_full", retryable: false });
    expect(classifySyncFailure({ status: 429, retryAfterMs: 90_000 })).toMatchObject({
      category: "rate_limited",
      retryable: true,
      backoffMs: 90_000,
    });
    expect(classifySyncFailure({ status: 503, attempt: 2 })).toMatchObject({
      category: "server_error",
      retryable: true,
      backoffMs: 5_000,
    });
    expect(classifySyncFailure({ offline: true, attempt: 99 })).toMatchObject({
      category: "transient_network",
      retryable: true,
      backoffMs: 120_000,
    });
    expect(computeCappedBackoffMs(100)).toBe(120_000);
  });

  it("实体白名单、笔记类型归一化与稳定负载比较忽略挥发性字段", () => {
    expect(isCoreSyncEntityType("favorite")).toBe(true);
    expect(isCoreSyncEntityType("future_entity_v99")).toBe(false);
    expect(normalizeSyncedNoteType("ppt")).toBe("ppt");
    expect(normalizeSyncedNoteType("unknown")).toBe("normal");
    expect(
      stableSyncPayload({ title: "A", content: "B", version: 1, updatedAt: "2026-01-01", isFavorite: 1 }),
    ).toBe(
      stableSyncPayload({ content: "B", title: "A", version: 9, updatedAt: "2026-12-26", isFavorite: 0 }),
    );
  });
});
