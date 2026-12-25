// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import envelopeFixture from "@/lib/encryptedNotes/__tests__/fixtures/envelope-v1.json";
import type { Note } from "@/types";

const stubs = vi.hoisted(() => ({
  note: null as unknown as Note, state: null as unknown, actions: {} as Record<string, ReturnType<typeof vi.fn>>,
  excel: vi.fn(), sheet: vi.fn(),
}));
const viewer = vi.hoisted(() => (name: string) => async () => {
  const react = await import("react");
  return { default: react.forwardRef<HTMLDivElement, { editable?: boolean; note?: Note; data?: string; noteId?: string }>((props, ref) => (
    <div ref={ref} data-viewer={name} data-editable={String(props.editable)}>{props.data ?? props.note?.title ?? props.noteId}</div>
  )) };
});

vi.mock("@/store/AppContext", () => ({ useApp: () => ({ state: stubs.state }), useAppActions: () => stubs.actions }));
vi.mock("@/lib/api", () => ({
  api: { getNote: async () => stubs.note, updateNote: vi.fn() },
  getServerUrl: () => "", getBaseUrl: () => "", getCurrentWorkspace: () => null, resolveAttachmentUrl: (url: string) => url,
}));
vi.mock("@/lib/realtime", () => ({ realtime: { on: () => () => {}, getConnectionId: () => null } }));
vi.mock("@/lib/noteLoadSource", () => ({
  loadNoteCacheFirst: ({ fetchRemote }: { fetchRemote: () => Promise<Note> }) => fetchRemote(),
  canApplyRevalidatedNote: () => false,
}));
vi.mock("@/hooks/useNoteLoader", () => ({ useNoteLoader: () => ({ loadNote: vi.fn() }) }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: {} }) }));
vi.mock("@/components/FormatAwareEditorPane", () => ({ default: () => null }));
vi.mock("@/lib/excelApi", () => ({ getExcelDocument: stubs.excel }));
vi.mock("@/lib/sheetApi", () => ({ getSheet: stubs.sheet }));
vi.mock("@/components/TiptapEditor", viewer("richtext"));
vi.mock("@/components/MarkdownEditor", viewer("markdown"));
vi.mock("@/components/PlainTextEditor", viewer("plaintext"));
vi.mock("@/components/PptDocumentEditor", viewer("ppt"));
vi.mock("@/components/WordDocumentEditor", viewer("word"));
vi.mock("@/components/ExcelWorkbookPreview", viewer("excel"));
vi.mock("@/components/HtmlPreviewPane", async (original) => ({
  ...await original<typeof import("@/components/HtmlPreviewPane")>(), ...await viewer("html")(),
}));
vi.mock("@/components/FolderSyncAttachmentPreviewPane", async (original) => ({
  ...await original<typeof import("@/components/FolderSyncAttachmentPreviewPane")>(), ...await viewer("attachment")(),
}));

import EditorSplitView from "../EditorSplitView";

const makeNote = (id: string, extra: Partial<Note> = {}): Note => ({
  id, userId: "owner", notebookId: "book", workspaceId: null,
  title: id, content: "", contentText: "", contentFormat: "tiptap-json", noteType: "normal",
  version: 1, tags: [], isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0,
  trashedAt: null, sortOrder: 0, createdAt: "", updatedAt: "", ...extra,
} as unknown as Note);

describe("分屏副栏按笔记类型选界面", () => {
  let container: HTMLDivElement;
  let root: Root;
  const shown = () => container.querySelector<HTMLElement>("[data-viewer]");
  const toggle = () => [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].at(-1)!;
  async function open(extra: Partial<Note>) {
    stubs.note = makeNote("secondary", extra);
    await act(async () => { root.render(<EditorSplitView key={JSON.stringify(extra).slice(0, 80)} />); });
    await vi.waitFor(async () => {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(container.querySelector("[data-viewer], [data-split-notice]")).not.toBeNull();
    });
  }

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    await i18n.changeLanguage("zh-CN");
    localStorage.clear();
    stubs.state = { editorSplit: { noteId: "secondary", direction: "right" }, activeNote: makeNote("primary"), openNoteTabs: [], searchQuery: "" };
    stubs.actions = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, { get: (target, name: string) => target[name] ??= vi.fn() });
    stubs.excel.mockReset().mockResolvedValue({ noteId: "secondary", title: "预算", data: { sheets: { a: { name: "一月" } } } });
    stubs.sheet.mockReset().mockResolvedValue({ noteId: "secondary", title: "清单", data: {
      version: 1, columns: [{ id: "c1", title: "名称", width: 120, align: "left" }], rows: [{ id: "r1", height: 32 }], cells: { "r1:c1": "苹果" },
    } });
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("DCC-004: 演示文稿、Word、纯文本和各种格式的正文用各自的编辑器打开，副栏里照样能改", async () => {
    const cases: Array<[string, Partial<Note>]> = [
      ["ppt", { noteType: "ppt", contentFormat: "ppt-json", content: "{}" }],
      ["ppt", { contentFormat: "ppt-json", content: "[]" }],
      ["word", { noteType: "word", content: "{\"type\":\"doc\",\"content\":[]}" }],
      ["plaintext", { contentFormat: "plaintext", content: "<!doctype html>" }],
      ["markdown", { contentFormat: "markdown", content: "# 标题" }],
      ["richtext", { content: "{\"type\":\"doc\"}" }],
    ];
    for (const [expected, extra] of cases) {
      await open(extra);
      expect([expected, shown()?.dataset.viewer, shown()?.dataset.editable]).toEqual([expected, expected, "true"]);
      expect(toggle().disabled).toBe(false);
    }
  });

  it("DCC-004: 网页和文件夹同步来的附件在副栏里只能看，不会被当成富文本改写", async () => {
    const cases: Array<[string, Partial<Note>]> = [
      ["html", { contentFormat: "html", content: "<p>网页</p>" }],
      ["html", { contentFormat: "tiptap-json", content: "<!doctype html><html><body>旧剪藏</body></html>" }],
      ["attachment", { contentFormat: "markdown", content: "<!-- nowen-folder-sync: relativePath=a.pdf -->" }],
    ];
    for (const [expected, extra] of cases) {
      await open(extra);
      expect([expected, shown()?.dataset.viewer]).toEqual([expected, expected]);
      expect(shown()?.dataset.editable).not.toBe("true");
      expect(toggle().disabled).toBe(true);
    }
  });

  it("DCC-004: 表格在副栏里显示内容，不会变成一篇看不见内容的空笔记", async () => {
    await open({ noteType: "excel", content: "" });
    expect(shown()?.dataset.viewer).toBe("excel");
    expect(shown()?.textContent).toContain("一月");
    expect(toggle().disabled).toBe(true);

    stubs.note = makeNote("secondary", { noteType: "sheet" });
    await act(async () => { root.render(<EditorSplitView key="sheet" />); });
    await vi.waitFor(async () => {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(container.querySelector("table")?.textContent).toContain("苹果");
    });

    stubs.sheet.mockRejectedValue(new Error("请求失败 (500)"));
    await act(async () => { root.render(<EditorSplitView key="failed" />); });
    await vi.waitFor(async () => {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(container.querySelector('[role="alert"]')).not.toBeNull();
    });
  });

  it("DCC-006: 加密笔记在副栏里不当正文打开，可以换到主编辑区解锁", async () => {
    await open({ contentFormat: "encrypted-note-v1", content: JSON.stringify(envelopeFixture.envelope) });
    expect(shown()).toBeNull();
    const notice = container.querySelector<HTMLElement>("[data-split-notice]")!;
    expect(notice.textContent).toContain("加密笔记");
    expect(toggle().disabled).toBe(true);
    await act(async () => { notice.querySelector("button")!.click(); });
    expect(stubs.actions.setActiveNote).toHaveBeenCalledWith(expect.objectContaining({ id: "secondary", contentFormat: "encrypted-note-v1" }));
  });
});
