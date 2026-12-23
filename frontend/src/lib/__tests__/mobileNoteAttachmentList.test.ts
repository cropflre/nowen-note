import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { installMobileLocalModuleBridge } from "../mobileLocalModuleBridge";
import type { NativeDatabase } from "../nativeDatabase";
import type { NativeLocalRepository } from "../nativeLocalRepository";

const id = (digit: string) => `${digit.repeat(8)}-2222-4333-8444-555555555555`;
const file = (digit: string, noteId: string, available = 1) => ({
  id: id(digit), noteId, filename: `${digit}.png`, mimeType: "image/png", size: 1, available, createdAt: `2026-12-0${digit}T00:00:00Z`, noteTitle: noteId,
});
let restore = () => {};
beforeEach(() => {
  localStorage.setItem("nowen-current-workspace", "personal");
  const rows = [file("1", "note-a"), file("2", "note-b"), file("3", "note-b"), file("4", "note-b"), file("5", "note-a", 0)];
  const content = `![a](/api/attachments/${id("2")}?w=1) ![b](https://localhost/_capacitor_file_/data/user/0/com.nowen.note/files/attachments/0123456789abcdef/${id("3")})`;
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (/SELECT content FROM notes/.test(sql)) return params[0] === "note-a" ? [{ content }] : [];
    return /a\.available=1/.test(sql) ? rows.filter((row) => row.available) : rows;
  });
  restore = installMobileLocalModuleBridge({ attachments: { resolveUrl: async (value: string) => value === id("5") ? null : `local:${value}` } } as unknown as NativeLocalRepository,
    { query } as unknown as NativeDatabase, "owner");
});
afterEach(() => { restore(); localStorage.removeItem("nowen-current-workspace"); });

it("DCC-007: 附件面板只列归属当前笔记或被正文引用的附件，旧本机路径也算引用", async () => {
  const result = await api.files.list({ noteId: "note-a", pageSize: 200, sort: "created_asc" });
  expect(result.items.map((item) => item.id)).toEqual([id("1"), id("2"), id("3"), id("5")]);
  expect(result.total).toBe(4);
});

it("分页总数按过滤后的数量算，还没下载到手机的附件给稳定地址", async () => {
  const result = await api.files.list({ noteId: "note-a", page: 2, pageSize: 3, sort: "created_asc" });
  expect(result).toMatchObject({ total: 4, page: 2, items: [{ id: id("5"), url: `/api/attachments/${id("5")}` }] });
});

it("不带笔记编号时仍只列手机上有内容的附件", async () => {
  expect((await api.files.list({ sort: "created_asc" })).total).toBe(4);
});
