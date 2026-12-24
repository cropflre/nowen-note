// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";

const mocks = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("@/lib/api", () => ({ api: { attachments: { upload: mocks.upload } }, getServerUrl: () => "", getCurrentWorkspace: () => null }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: { markdownDefaultViewMode: "source", remoteImagePasteMode: "keep-remote" } }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("@/components/MarkdownPreview", () => ({ MarkdownPreview: () => null }));
vi.mock("@/components/AttachmentLibraryPicker", () => ({ default: () => null }));
vi.mock("@/components/NoteLinkExtension", () => ({ NoteLinkMenu: () => null }));
vi.mock("@/components/TagInput", () => ({ default: () => null }));
import MarkdownEditor from "../MarkdownEditorImpl";
import i18n from "@/i18n";
import { dropFailedUpload, getFailedUploads } from "@/lib/failedUploads";
import { toast } from "@/lib/toast";
import { UploadRequestError } from "@/lib/uploadRequest";

const makeNote = (id: string, content: string) => ({
  id, userId: "owner", notebookId: "book", workspaceId: null, title: "上传", content, contentText: content,
  contentFormat: "markdown", isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0,
  trashedAt: null, version: 1, sortOrder: 0, createdAt: "", updatedAt: "",
} as Note);
const note = makeNote("note-1", "前文\n\n后文");
const other = makeNote("note-2", "另一篇");

const unreachable = () => new UploadRequestError("网络连接失败", { code: "NETWORK_ERROR", retryable: true });
const refused = (status: number) => new UploadRequestError("被拒绝", { code: "HTTP_ERROR", status, retryable: false });
const file = (name: string, type: string) => new File([name], name, { type });
const pdf = (name: string) => file(name, "application/pdf");
const saved = (item: File) => ({
  id: item.name, url: `/api/attachments/${item.name}`, filename: item.name, size: item.size, mimeType: item.type,
  category: item.type.startsWith("image/") ? "image" : "file",
});

describe("Markdown 里没传上去的文件", () => {
  let host: HTMLDivElement;
  let root: Root;
  const view = () => EditorView.findFromDOM(host.querySelector<HTMLElement>(".cm-editor")!)!;
  const body = () => view().state.doc.toString();
  const rows = () => Array.from(host.querySelectorAll<HTMLElement>("[data-failed-upload]"));
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const cursorTo = (anchor: number) => act(async () => { view().dispatch({ selection: { anchor } }); });
  async function render(value = note, props: Partial<React.ComponentProps<typeof MarkdownEditor>> = {}) {
    await act(async () => root.render(<MarkdownEditor note={value} onUpdate={() => {}} {...props} />));
  }
  async function send(type: "drop" | "paste", files: File[], data: Record<string, string> = {}) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, type === "drop" ? "dataTransfer" : "clipboardData", {
      value: { items: [], files, types: Object.keys(data), getData: (key: string) => data[key] || "" },
    });
    await act(async () => { view().contentDOM.dispatchEvent(event); });
  }
  async function press(text: string, from: ParentNode = host) {
    const button = Array.from(from.querySelectorAll("button")).find((item) => item.textContent === text);
    if (!button) throw new Error(`没有按钮：${text}`);
    await act(async () => { button.click(); });
  }
  /** 用工具栏按钮选文件；测试里直接把文件交给选择框。 */
  async function choose(title: string, ...files: File[]) {
    let accept = "";
    const open = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
      accept = this.accept;
      Object.defineProperty(this, "files", { configurable: true, value: files });
      this.dispatchEvent(new Event("change"));
    });
    await act(async () => { host.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!.click(); });
    open.mockRestore();
    return accept;
  }

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    await i18n.changeLanguage("zh-CN");
    vi.useFakeTimers();
    vi.clearAllMocks();
    localStorage.clear();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    // jsdom 的 Blob 缺少 arrayBuffer，判断文件是不是图片时要读文件头。
    Object.defineProperty(Blob.prototype, "arrayBuffer", { configurable: true, value: async () => new ArrayBuffer(0) });
    // jsdom 没有排版，落点按当前光标处理。
    vi.spyOn(EditorView.prototype, "posAtCoords").mockReturnValue(null as unknown as number);
    mocks.upload.mockImplementation(async (_noteId: string, item: File) => saved(item));
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    await render();
  });
  afterEach(async () => {
    for (const id of [note.id, other.id]) getFailedUploads(id).forEach((item) => dropFailedUpload(item.id));
    await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  });

  it("DCC-003: 拖进来的文件没传上去时说明原因，连上后自动放回原来的位置", async () => {
    await cursorTo(3);
    mocks.upload.mockRejectedValueOnce(unreachable());
    await send("drop", [pdf("a.pdf"), pdf("b.pdf")]);
    expect(body()).toBe("前文\n[📎 b.pdf (5 B)](/api/attachments/b.pdf)\n后文");
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain("连不上服务器，会自动重试");

    // 等待期间接着写，光标在末尾。
    await act(async () => { view().dispatch({ changes: { from: view().state.doc.length, insert: "，继续写" }, selection: { anchor: view().state.doc.length + 4 } }); });
    await wait(5_000);
    expect(mocks.upload).toHaveBeenCalledTimes(3);
    expect(body()).toBe("前文\n[📎 a.pdf (5 B)](/api/attachments/a.pdf)[📎 b.pdf (5 B)](/api/attachments/b.pdf)\n后文，继续写");
    expect(view().state.selection.main.head).toBe(view().state.doc.length);
    expect(rows()).toEqual([]);
  });

  it("一次粘贴几个文件全部放进正文，顺序不变", async () => {
    await cursorTo(3);
    await send("paste", [file("1.png", "image/png"), pdf("2.pdf"), file("3.png", "image/png")]);
    expect(mocks.upload.mock.calls.map(([, item]) => item.name)).toEqual(["1.png", "2.pdf", "3.png"]);
    expect(body()).toBe("前文\n![1](/api/attachments/1.png)[📎 2.pdf (5 B)](/api/attachments/2.pdf)\n![3](/api/attachments/3.png)\n\n后文");
  });

  it("几张图片重传后各占一行，光标停在原处时接在图片后面", async () => {
    const failed = vi.spyOn(toast, "error");
    await cursorTo(3);
    mocks.upload.mockRejectedValueOnce(unreachable()).mockRejectedValueOnce(unreachable());
    await send("paste", [file("1.png", "image/png"), file("2.png", "image/png")]);
    expect(body()).toBe(note.content);
    expect(rows()).toHaveLength(2);
    // 提示和列表说同一个原因，不带程序内部的报错。
    expect(new Set(failed.mock.calls.map(([message]) => message))).toEqual(new Set(["文件没有传上去：连不上服务器"]));
    await wait(6_000);
    expect(body()).toBe("前文\n![1](/api/attachments/1.png)\n![2](/api/attachments/2.png)\n\n后文");
    expect(view().state.selection.main.head).toBe(body().indexOf("\n后文"));
  });

  it("工具栏选的附件失败后点重试就行，不用重新选文件", async () => {
    await cursorTo(2);
    mocks.upload.mockRejectedValueOnce(refused(401));
    await choose("上传新附件", pdf("合同.pdf"));
    expect(rows()[0].textContent).toContain("登录已过期，重新登录后点重试");
    await press("重试", rows()[0]);
    expect(mocks.upload.mock.calls[1][1]).toBe(mocks.upload.mock.calls[0][1]);
    expect(body()).toBe("前文[📎 合同.pdf (10 B)](/api/attachments/合同.pdf)\n\n后文");
    expect(rows()).toEqual([]);
  });

  it("插入本地视频用 Markdown 的视频语法，不写 HTML", async () => {
    const accept = await choose("上传本地视频", file("演示 (1).mp4", "video/mp4"));
    expect(accept).toBe("video/*");
    expect(body()).toContain('@[video](/api/attachments/演示%20(1%29.mp4?inline=1 "演示 (1).mp4")');
    expect(body()).not.toContain("<video");
  });

  it("DCC-006: 上传途中换了笔记，文件留给原来的笔记，回来后放到光标处", async () => {
    const info = vi.spyOn(toast, "info");
    let finish!: () => void;
    mocks.upload.mockImplementationOnce((_noteId: string, item: File) => new Promise((resolve) => { finish = () => resolve(saved(item)); }));
    await send("drop", [pdf("慢.pdf")]);
    await render(other);
    await act(async () => finish());
    expect(body()).toBe("另一篇");
    expect(rows()).toEqual([]);
    expect(info).toHaveBeenCalledWith("“慢.pdf”已上传。回到原来的笔记就能放进正文", expect.anything());

    await render(note);
    expect(rows()[0].textContent).toContain("已上传，还没放进正文");
    await cursorTo(2);
    await press("放进正文", rows()[0]);
    expect(body()).toBe("前文[📎 慢.pdf (7 B)](/api/attachments/慢.pdf)\n\n后文");
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  });

  it("只读打开、后来改成可编辑的笔记能粘贴和拖入文件，改回只读就不能", async () => {
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(note, { editable: false });
    await send("paste", [pdf("a.pdf")]);
    expect(mocks.upload).not.toHaveBeenCalled();

    await render(note, { editable: true });
    await send("paste", [pdf("a.pdf")]);
    await send("drop", [pdf("b.pdf")]);
    expect(mocks.upload.mock.calls.map(([, item]) => item.name)).toEqual(["a.pdf", "b.pdf"]);

    await render(note, { editable: false });
    await send("drop", [pdf("c.pdf")]);
    expect(mocks.upload).toHaveBeenCalledTimes(2);
  });

  it("访客没有重传列表，只提示原因", async () => {
    const error = vi.spyOn(toast, "error");
    mocks.upload.mockRejectedValue(refused(403));
    await render(note, { isGuest: true });
    await send("drop", [pdf("b.pdf")]);
    expect(rows()).toEqual([]);
    expect(getFailedUploads(note.id)).toEqual([]);
    expect(error).toHaveBeenCalledWith("文件没有传上去：你没有往这篇笔记上传附件的权限");
  });
});
