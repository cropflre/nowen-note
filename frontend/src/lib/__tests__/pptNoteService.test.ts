import { beforeEach, describe, expect, it, vi } from "vitest";
import { exportPptNote, importPptxAsNote } from "@/lib/pptNoteService";

const mocks = vi.hoisted(() => ({
  calls: [] as string[], create: vi.fn(), remove: vi.fn(), getNote: vi.fn(), updateNoteConfirmed: vi.fn(),
  createPptx: vi.fn(), saveGeneratedFile: vi.fn(),
}));
vi.mock("@/lib/api", () => ({
  api: { getNote: mocks.getNote, updateNoteConfirmed: mocks.updateNoteConfirmed },
  resolveAttachmentUrl: (url: string) => `https://phone.local${url}`,
  getBaseUrl: () => "https://server.test/api",
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: { create: mocks.create, remove: mocks.remove } }));
vi.mock("@/lib/generatedFileDownload", () => ({ saveGeneratedFile: mocks.saveGeneratedFile }));
vi.mock("@/office", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/office")>(),
  parsePptx: async () => ({ version: 1, theme: "classic-light", aspectRatio: "16:9", slides: [{ id: "s1", layout: "title", title: "封面" }] }),
  createPptx: mocks.createPptx,
}));

const file = new File(["pptx"], "季度汇报.pptx");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.create.mockResolvedValue({ id: "note:deck", resourceId: "deck" });
  mocks.getNote.mockResolvedValue({ id: "deck", version: 1, title: "季度汇报", content: "{}" });
  mocks.updateNoteConfirmed.mockImplementation(async (id: string, patch: object) => ({ id, ...patch, version: 2 }));
  mocks.remove.mockResolvedValue({});
});

describe("导入演示文稿", () => {
  // 手机上新建的笔记先存在本机，服务器还没有它，建到别处再移动会报“内容节点不存在”。
  it("直接建在选定的位置，再写入幻灯片", async () => {
    for (const parentId of [null, "notebook:n1", "note:parent"]) {
      const { note } = await importPptxAsNote({ parentId, file });
      expect(mocks.create).toHaveBeenLastCalledWith({ parentId, nodeType: "ppt", title: "季度汇报" });
      expect(mocks.updateNoteConfirmed).toHaveBeenLastCalledWith("deck", expect.objectContaining({ title: "季度汇报", contentFormat: "ppt-json", version: 1 }));
      expect(JSON.parse(note.content).slides[0].title).toBe("封面");
    }
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("内容没写进去时不留下空白演示文稿", async () => {
    mocks.updateNoteConfirmed.mockRejectedValue(new Error("服务器没有响应"));
    await expect(importPptxAsNote({ parentId: null, file })).rejects.toThrow("服务器没有响应");
    expect(mocks.remove).toHaveBeenCalledWith("note:deck", "subtree");
  });
});

describe("导出演示文稿", () => {
  it("图片从当前设备能读到的地址取，还没上传的图片也带上", async () => {
    mocks.getNote.mockResolvedValue({ id: "deck", title: "季度汇报", content: JSON.stringify({ version: 1, slides: [{ id: "s1", layout: "text-image", title: "图", imageUrl: "/api/attachments/a1" }] }) });
    mocks.createPptx.mockImplementation(async (_deck: unknown, options: { resolveImage: (url: string) => Promise<unknown> }) => {
      expect(await options.resolveImage("/api/attachments/a1")).toEqual({ bytes: new Uint8Array([1, 2]), mime: "image/png" });
      return new Uint8Array([3]);
    });
    const request = vi.fn(async () => new Response(new Uint8Array([1, 2]), { headers: { "content-type": "image/png" } }));
    vi.stubGlobal("fetch", request);
    mocks.saveGeneratedFile.mockResolvedValue("canceled");
    await expect(exportPptNote("deck")).resolves.toBe("canceled");
    expect(request).toHaveBeenCalledWith("https://phone.local/api/attachments/a1", expect.anything());
    expect(mocks.saveGeneratedFile).toHaveBeenCalledWith(expect.any(Blob), "季度汇报.pptx");
    vi.unstubAllGlobals();
  });
});
