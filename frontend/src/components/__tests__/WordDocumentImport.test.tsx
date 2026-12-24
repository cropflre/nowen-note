import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import WordDocumentEditor from "@/components/WordDocumentEditor";
import { api } from "@/lib/api";
import { createDocx } from "@/office";
import type { DocxIR } from "@/office/ir/document";
import type { Note } from "@/types";

const picked = vi.hoisted(() => ({ file: null as File | null }));
vi.mock("@/components/ui/confirm", () => ({ confirm: async () => true }));
vi.mock("@/lib/wordNoteService", async (original) => ({
  ...await original<typeof import("@/lib/wordNoteService")>(),
  pickDocxFile: async () => picked.file,
}));

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };

beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  let serial = 0;
  URL.createObjectURL = () => `blob:https://nowen.example/${++serial}`;
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  URL.createObjectURL = original.create; URL.revokeObjectURL = original.revoke;
  vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = "";
});

it("导入 Word 时内嵌图片上传成附件，不会变成占位文字", async () => {
  const ir = {
    meta: { title: "带图文档" },
    sections: [{ body: [{ type: "paragraph", runs: [{ type: "run", text: "正文" }, { type: "image", src: `data:image/png;base64,${PNG}`, widthPt: 60, heightPt: 60, alt: "示意图" }] }] }],
  } satisfies DocxIR;
  const blob = await createDocx(ir, { title: "带图文档" });
  picked.file = new File([blob], "带图文档.docx", { type: blob.type });
  // 页面安全策略里 connect-src 不含 blob:，真实浏览器读取图片地址一定失败。
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => { throw new TypeError(`Refused to connect to ${String(input)}`); }));
  const upload = vi.spyOn(api.attachments, "upload").mockResolvedValue({ url: "/api/attachments/123e4567-e89b-42d3-a456-426614174000" } as Awaited<ReturnType<typeof api.attachments.upload>>);
  const saved = vi.fn();

  const container = document.body.appendChild(document.createElement("div")), root = createRoot(container);
  const note = { id: "word-note", title: "无标题", content: "", contentText: "", contentFormat: "tiptap-json", noteType: "word", version: 1, isLocked: 0, isTrashed: 0 } as unknown as Note;
  await act(async () => { root.render(<WordDocumentEditor note={note} onUpdate={saved} />); });
  try {
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="导入 Word 文件"]')!.click(); });
    await vi.waitFor(async () => { await act(async () => undefined); expect(saved).toHaveBeenCalled(); }, 5_000);
    const content = saved.mock.calls.at(-1)![0].content as string;
    expect(content).toContain('"src":"/api/attachments/123e4567-e89b-42d3-a456-426614174000"');
    expect(content).not.toContain("[图片");
    const [noteId, file] = upload.mock.calls[0] as unknown as [string, File];
    expect(noteId).toBe("word-note");
    expect(file.type).toBe("image/png");
    expect(file.size).toBe(atob(PNG).length);
  } finally { await act(async () => { root.unmount(); }); }
});
