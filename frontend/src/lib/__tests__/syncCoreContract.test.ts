import { describe, expect, it } from "vitest";
import { isCoreSyncEntityType, normalizeSyncedNoteType, stableSyncPayload } from "@/lib/syncCoreContract";

// 两个引擎在同样场景下的结果由 backend/tests/sync-v2-two-engines-contract.test.ts 核对。
describe("手机端同步的协议约定", () => {
  it("认不得的实体不接收，认不得的笔记类型按普通笔记处理", () => {
    expect(isCoreSyncEntityType("favorite")).toBe(true);
    expect(isCoreSyncEntityType("future_entity_v99")).toBe(false);
    for (const type of ["word", "ppt", "journal", "sheet", "excel"]) expect(normalizeSyncedNoteType(type)).toBe(type);
    expect(normalizeSyncedNoteType("unknown")).toBe("normal");
  });

  it("比较内容时不看版本、时间和停用的收藏列，也不看字段顺序", () => {
    expect(
      stableSyncPayload({ title: "A", content: "B", version: 1, updatedAt: "2026-01-01", isFavorite: 1 }),
    ).toBe(
      stableSyncPayload({ content: "B", title: "A", version: 9, updatedAt: "2026-12-26", isFavorite: 0 }),
    );
    expect(stableSyncPayload({ title: "A" })).not.toBe(stableSyncPayload({ title: "B" }));
  });
});
