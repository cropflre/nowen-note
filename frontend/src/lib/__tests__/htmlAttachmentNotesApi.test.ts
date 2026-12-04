import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api";
import {
  chunkHtmlAttachmentItems,
  submitHtmlAttachmentConversion,
  type HtmlAttachmentConvertItem,
  type HtmlAttachmentConvertRequest,
} from "@/lib/htmlAttachmentNotesApi";

function item(index: number, contentSize = 10): HtmlAttachmentConvertItem {
  return {
    attachmentId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    title: `第 ${index} 篇`,
    content: "x".repeat(contentSize),
    contentText: "",
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("HTML 附件转笔记分批提交", () => {
  it("按条数与体积分批，超大的单项独占一批", () => {
    const small = Array.from({ length: 23 }, (_, index) => item(index));
    expect(chunkHtmlAttachmentItems(small).map((chunk) => chunk.length)).toEqual([10, 10, 3]);

    const big = [item(1, 3 * 1024 * 1024), item(2, 3 * 1024 * 1024), item(3, 5 * 1024 * 1024), item(4)];
    expect(chunkHtmlAttachmentItems(big).map((chunk) => chunk.map((entry) => entry.title))).toEqual([
      ["第 1 篇"],
      ["第 2 篇"],
      ["第 3 篇"],
      ["第 4 篇"],
    ]);
  });

  it("后一批承接前一批返回的源笔记版本，失败时停止并保留已完成结果", async () => {
    const versions: Array<number | undefined> = [];
    let call = 0;
    vi.spyOn(api, "convertHtmlAttachmentsToNotes").mockImplementation(async (body: HtmlAttachmentConvertRequest) => {
      versions.push(body.sourceVersion);
      call += 1;
      if (call === 3) throw Object.assign(new Error("conflict"), { code: "VERSION_CONFLICT", status: 409 });
      return {
        source: { id: "source", title: "目录", version: (body.sourceVersion || 0) + 1, updatedAt: "", contentText: "", contentFormat: "tiptap-json", changed: true },
        created: body.items.map((entry) => ({
          attachmentId: entry.attachmentId,
          noteId: `note-${entry.attachmentId}`,
          title: entry.title,
          treeNodeId: "node",
          treeParentId: null,
          replacedLinks: 1,
          version: 1,
          updatedAt: "",
          contentText: "",
          notebookId: null,
          workspaceId: null,
        })),
      };
    });

    const progress: number[] = [];
    const result = await submitHtmlAttachmentConversion(
      { sourceNoteId: "source", sourceVersion: 7, placement: "child", replaceMode: "card" },
      Array.from({ length: 25 }, (_, index) => item(index)),
      (done) => progress.push(done),
    );

    expect(versions).toEqual([7, 8, 9]);
    expect(progress).toEqual([10, 20]);
    expect(result.created).toHaveLength(20);
    expect(result.source?.version).toBe(9);
    expect((result.error as { code?: string }).code).toBe("VERSION_CONFLICT");
  });
});
