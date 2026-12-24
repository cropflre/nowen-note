import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ phone: true, saveServer: vi.fn(), saveGenerated: vi.fn(), saveAs: vi.fn() }));
vi.mock("file-saver", () => ({ saveAs: mocks.saveAs }));
vi.mock("@/lib/androidFileActions", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/androidFileActions")>(),
  canUseAndroidFiles: () => mocks.phone,
  saveServerAndroidFile: mocks.saveServer,
  saveGeneratedAndroidFile: mocks.saveGenerated,
}));

import { AndroidSaveError } from "@/lib/androidFileActions";
import { api } from "@/lib/api";
import { exportAllNotes, exportNotebook, exportSingleNote, exportSingleNoteAsHtml } from "@/lib/exportService";

const note = (content: string, contentFormat = "markdown") => ({
  id: "n1", title: "出差记录", content, contentText: content, contentFormat, notebookId: "b1", notebookName: "工作",
  createdAt: "2026-12-01 08:00:00", updatedAt: "2026-12-02 08:00:00",
});
const ready = { id: "j1", state: "ready" as const, current: 1, total: 1, message: "完成", filename: "出差记录.zip", downloadToken: "t1", warnings: 0 };
const wholeAccount = async () => {
  const steps: string[] = [];
  const result = await exportAllNotes((step) => steps.push(`${step.phase}:${step.current}`), { workspaceId: "personal" });
  return { result, steps };
};

beforeEach(() => {
  mocks.phone = true;
  for (const mock of [mocks.saveServer, mocks.saveGenerated, mocks.saveAs]) mock.mockReset();
  mocks.saveServer.mockResolvedValue(true);
  mocks.saveGenerated.mockResolvedValue(true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(api, "getExportNotes").mockResolvedValue([note("正文")]);
  vi.spyOn(api, "createMarkdownExportJob").mockResolvedValue({ job: { ...ready, state: "queued" } });
  vi.spyOn(api, "getMarkdownExportJob").mockResolvedValue({ job: ready });
  vi.spyOn(api, "downloadMarkdownExport").mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); });

describe("手机导出笔记：存进手机才算完成", () => {
  it("DCC-008: 整库导出等文件写进手机才报完成，中途有取回进度", async () => {
    let written = false;
    mocks.saveServer.mockImplementation(async ({ onProgress }: { onProgress(loaded: number, total: number): void }) => {
      onProgress(50, 100);
      await new Promise((resolve) => setTimeout(resolve, 20));
      written = true;
      return true;
    });
    const steps: string[] = [];
    await expect(exportAllNotes((step) => {
      steps.push(`${step.phase}:${step.current}`);
      if (step.phase === "done") expect(written).toBe(true);
    }, { workspaceId: "personal" })).resolves.toBe(true);
    expect(mocks.saveServer).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringMatching(/\/export\/download\/t1$/), filename: "出差记录.zip" }));
    expect(steps.slice(-2)).toEqual(["packing:97", "done:1"]);
    expect(api.downloadMarkdownExport).not.toHaveBeenCalled();
  });

  it("整库导出时取消保存不报完成，没存成功时给出原因", async () => {
    mocks.saveServer.mockResolvedValueOnce(false);
    const canceled = await wholeAccount();
    expect(canceled.result).toBe("canceled");
    expect(canceled.steps.some((step) => step.startsWith("done"))).toBe(false);

    mocks.saveServer.mockRejectedValueOnce(new AndroidSaveError("手机存储空间不足", "NO_SPACE"));
    const messages: string[] = [];
    await expect(exportAllNotes((step) => { if (step.phase === "error") messages.push(step.message); }, { workspaceId: "personal" })).resolves.toBe(false);
    expect(messages).toHaveLength(1);
  });

  it("带附件的单篇笔记没存进手机时抛出原因，不改存一份内嵌图片的副本", async () => {
    for (const format of ["markdown", "html"]) {
      vi.spyOn(api, "getNote").mockResolvedValue(note(
        format === "markdown" ? "![图](/api/attachments/a1)" : '<p><img src="/api/attachments/a1"></p>', format,
      ) as unknown as Awaited<ReturnType<typeof api.getNote>>);
      mocks.saveServer.mockRejectedValueOnce(new AndroidSaveError("手机存储空间不足", "NO_SPACE"));
      await expect(exportSingleNote("n1")).rejects.toThrow("手机存储空间不足");
      mocks.saveServer.mockResolvedValueOnce(false);
      await expect(exportSingleNote("n1")).resolves.toBe("canceled");
      await expect(exportSingleNote("n1")).resolves.toBe(true);
    }
    expect(mocks.saveGenerated).not.toHaveBeenCalled();
    expect(mocks.saveAs).not.toHaveBeenCalled();
  });

  it("没有附件的 Markdown、HTML 和整个目录也直接存进手机", async () => {
    vi.spyOn(api, "getNote").mockResolvedValue(note("# 标题") as unknown as Awaited<ReturnType<typeof api.getNote>>);
    const saved = () => mocks.saveGenerated.mock.calls.at(-1)!.slice(1);
    const folder = { notebookId: "b1", notebookName: "工作", descendantNotebookIds: new Set(["b1"]) };
    await expect(exportSingleNote("n1")).resolves.toBe(true);
    expect(saved()).toEqual(["出差记录.md", "text/markdown"]);
    await expect(exportSingleNoteAsHtml("n1")).resolves.toBe(true);
    expect(saved()).toEqual(["出差记录.html", "text/html"]);
    await expect(exportNotebook(folder)).resolves.toBe(true);
    expect(saved()[0]).toMatch(/^工作_\d{4}-\d{2}-\d{2}\.zip$/);

    mocks.saveGenerated.mockResolvedValue(false);
    await expect(exportSingleNote("n1")).resolves.toBe("canceled");
    await expect(exportSingleNoteAsHtml("n1")).resolves.toBe(false);
    await expect(exportNotebook(folder)).resolves.toBe("canceled");
    expect(mocks.saveAs).not.toHaveBeenCalled();
  });

  it("电脑和网页仍由浏览器下载", async () => {
    mocks.phone = false;
    vi.spyOn(api, "getNote").mockResolvedValue(note("# 标题") as unknown as Awaited<ReturnType<typeof api.getNote>>);
    await expect(exportSingleNote("n1")).resolves.toBe(true);
    await expect(exportSingleNote("n1", { forceZip: true })).resolves.toBe(true);
    expect(mocks.saveAs).toHaveBeenCalledWith(expect.any(Blob), "出差记录.md");
    expect(api.downloadMarkdownExport).toHaveBeenCalledWith("t1", "出差记录.zip");
    expect(mocks.saveServer).not.toHaveBeenCalled();
  });
});
