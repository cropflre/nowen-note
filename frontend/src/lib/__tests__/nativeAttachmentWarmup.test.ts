import { describe, expect, it, vi } from "vitest";
import { NativeLocalRepository } from "../nativeLocalRepository";
import type { NativeDatabase } from "../nativeDatabase";

function setup(count: number) {
  // 数据库按 updatedAt 倒序给出，最近修改的在前。
  const rows = Array.from({ length: count }, (_, index) => ({ id: `attachment-${index}` }));
  const query = vi.fn(async (sql: string, values: unknown[] = []) => sql.includes("WHERE id=?") ? rows.filter((row) => row.id === values[0]) : rows);
  const waiting: Array<{ id: string; finish: () => void }> = [];
  const resolveUrl = vi.fn((id: string) => new Promise<string>((resolve) => { waiting.push({ id, finish: () => resolve(`local:${id}`) }); }));
  const repository = new NativeLocalRepository({
    db: { query } as unknown as NativeDatabase, attachments: { resolveUrl } as never,
    accountId: "account", userId: "user", getScopeKey: () => "personal",
  });
  const settle = async () => { for (let index = 0; index < 10; index++) await Promise.resolve(); };
  return { repository, query, resolveUrl, waiting, settle };
}

describe("手机附件地址在后台准备", () => {
  it("DCC-003: 300 个附件同时最多准备 4 个，最近修改的先准备", async () => {
    const { repository, query, resolveUrl, waiting, settle } = setup(300);
    const done = repository.warmAttachmentUrls();
    await settle();
    expect(String(query.mock.calls[0][0])).toMatch(/available=1 ORDER BY updatedAt DESC/);
    let most = 0;
    while (waiting.length) { most = Math.max(most, waiting.length); waiting.shift()!.finish(); await settle(); }
    await done;
    expect(most).toBe(4);
    expect(resolveUrl.mock.calls.map(([id]) => id)).toEqual(Array.from({ length: 300 }, (_, index) => `attachment-${index}`));
  });

  it("界面用到的附件不用排在后面等，已经准备好的不再重复", async () => {
    const { repository, resolveUrl, waiting, settle } = setup(20);
    const done = repository.warmAttachmentUrls();
    await settle();
    const wanted = repository.prepareAttachmentUrl("attachment-15");
    await settle();
    waiting.splice(waiting.findIndex(({ id }) => id === "attachment-15"), 1)[0].finish();
    await wanted;
    expect(repository.getCachedAttachmentUrl("attachment-15")).toBe("local:attachment-15");
    while (waiting.length) { waiting.shift()!.finish(); await settle(); }
    await done;
    expect(resolveUrl.mock.calls.filter(([id]) => id === "attachment-15")).toHaveLength(1);
  });

  it("DCC-006: 换账号后不再继续准备旧账号的附件；没下载完整的附件不处理", async () => {
    const { repository, resolveUrl, waiting, settle } = setup(50);
    let current = true;
    const done = repository.warmAttachmentUrls(() => current);
    await settle();
    current = false;
    while (waiting.length) { waiting.shift()!.finish(); await settle(); }
    await done;
    expect(resolveUrl).toHaveBeenCalledTimes(4);
    await repository.prepareAttachmentUrl("not-downloaded");
    expect(resolveUrl).toHaveBeenCalledTimes(4);
  });
});
