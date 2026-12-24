import { describe, expect, it } from "vitest";
import { packTreeSnapshot, unpackTreeSnapshot } from "../nativeTreeSnapshot";

const capabilities = { canView: true, canComment: true, canCreate: true, canEdit: true, canDelete: true, canMove: true, canDownload: true, canReshare: true, canManageMembers: true };
/** 和服务器返回的目录节点字段一致，并混进缺字段、空值、共享节点和看起来像别的值的标题。 */
function nodes(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const folder = i % 10 === 0, resourceId = `${String(i).padStart(8, "0")}-fc38-479b-bc33-5656924c7bb3`, id = `${folder ? "notebook" : "note"}:${resourceId}`;
    return {
      id, userId: "d390645a-70da-437d-a49a-e1a74a2047b9", workspaceId: null, scopeKey: "personal:d390645a-70da-437d-a49a-e1a74a2047b9",
      parentId: i < 10 ? null : `notebook:${String(i - i % 10).padStart(8, "0")}-fc38-479b-bc33-5656924c7bb3`,
      nodeType: folder ? "folder" : "markdown", resourceType: folder ? "notebook" : "note", resourceId: i === 7 ? "x" : resourceId, sortOrder: i % 7, isDeleted: 0, deletedAt: null,
      createdAt: `2026-11-29 0${i % 10}:30:00`, updatedAt: `2026-11-29 1${i % 10}:10:00`,
      title: i === 3 ? "{\"canView\":true}" : i === 4 ? "null" : i === 5 ? id : i === 6 ? "1" : `第 ${i} 篇 "引号" \\ 换行\n`,
      ...(folder ? { isPasswordProtected: i % 20 ? 0 : 1 } : { noteType: i % 3 ? "normal" : "excel", extra: i === 8 ? { canView: true } : i === 9 ? "{\"canView\":true}" : 1 }),
      ...(i === 11 ? {} : { access: i === 12 ? null : i === 13 ? {} : { nodeId: id, rolePreset: i % 4 ? "admin" : "reader", capabilities: { ...capabilities, canEdit: i % 4 > 0 }, source: i % 4 ? "owner" : "inherited", sourceNodeId: i % 4 ? id : "notebook:shared" } }),
    };
  });
}

describe("手机目录离线快照的存法", () => {
  it("DCC-009: 大目录按列去重后读回来和原来完全一样，小目录保持旧版本也能读的数组", () => {
    for (const count of [0, 1, 299, 300, 2_000]) {
      const source = nodes(count), stored = packTreeSnapshot(source);
      expect(unpackTreeSnapshot(stored)).toEqual(source);
      expect(Array.isArray(JSON.parse(stored))).toBe(count < 300);
    }
    // 所有节点某一列都相同、都不同或都没有时走省略写法，也要读得回来。
    const flat = Array.from({ length: 400 }, (_, i) => ({ id: `note:${i}`, same: "a", nothing: null, title: `t${i}` }));
    expect(unpackTreeSnapshot(packTreeSnapshot(flat))).toEqual(flat);
  });

  it("DCC-009: 一万个节点的快照不到原来的七分之一，不会把手机内存用尽", () => {
    const source = nodes(10_000);
    expect(packTreeSnapshot(source).length).toBeLessThan(JSON.stringify(source).length / 7);
  });

  it("DCC-013: 旧版本读到新格式只会当作没有快照，新版本读到损坏或不认识的内容也不会当成空目录", () => {
    // 1.6.6 的两处读取都要求 JSON.parse 的结果是数组，否则拒绝离线展示和本机改目录。
    expect(Array.isArray(JSON.parse(packTreeSnapshot(nodes(500))))).toBe(false);
    expect(unpackTreeSnapshot("null")).toBeNull();
    expect(unpackTreeSnapshot("{\"format\":\"later\"}")).toBeNull();
    expect(() => unpackTreeSnapshot("{broken")).toThrow();
    expect(() => unpackTreeSnapshot("{\"format\":\"columns\",\"count\":1,\"columns\":{}}")).toThrow();
  });
});
