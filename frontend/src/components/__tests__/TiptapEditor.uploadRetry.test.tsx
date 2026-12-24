import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/react";
import type { Note } from "@/types";

const mocks = vi.hoisted(() => ({ upload: vi.fn(), editor: null as Editor | null }));
vi.mock("@tiptap/react", async () => {
  const actual = await vi.importActual<typeof import("@tiptap/react")>("@tiptap/react");
  return { ...actual, useEditor: (...args: Parameters<typeof actual.useEditor>) => {
    const editor = actual.useEditor(...args);
    mocks.editor = editor;
    return editor;
  } };
});
vi.mock("@/lib/api", () => ({ api: { attachments: { upload: mocks.upload } }, getServerUrl: () => "", getCurrentWorkspace: () => null, resolveAttachmentUrl: (url: string) => url }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: { remoteImagePasteMode: "keep-remote" } }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("../ResizableImageView", () => ({ createResizableImageNodeView: () => () => ({ dom: document.createElement("img") }) }));
vi.mock("@/components/TagInput", () => ({ default: () => null }));
// jsdom 里退场动画不会结束，提示气泡直接移除。
vi.mock("framer-motion", async (importOriginal) => ({
  ...await importOriginal<typeof import("framer-motion")>(),
  AnimatePresence: ({ children }: { children?: React.ReactNode }) => children,
}));
import TiptapEditor from "../TiptapEditor";
import i18n from "@/i18n";
import { dropFailedUpload, getFailedUploads } from "@/lib/failedUploads";
import { toast } from "@/lib/toast";
import { UploadRequestError } from "@/lib/uploadRequest";

const paragraph = (text: string) => ({ type: "paragraph", ...(text && { content: [{ type: "text", text }] }) });
const makeNote = (id: string, texts: string[]) => ({
  id, userId: "owner", notebookId: "book", workspaceId: null,
  title: "上传", content: JSON.stringify({ type: "doc", content: texts.map(paragraph) }),
  contentText: texts.join("\n"), contentFormat: "tiptap-json", version: 1, tags: [],
} as unknown as Note);
const note = makeNote("note-1", ["第一段", "第二段"]);
const other = makeNote("note-2", ["另一篇"]);

const unreachable = () => new UploadRequestError("网络连接失败", { code: "NETWORK_ERROR", retryable: true });
const refused = (status: number, maxSizeBytes?: number) =>
  new UploadRequestError("被拒绝", { code: "HTTP_ERROR", status, retryable: false, maxSizeBytes });
const pdf = (name: string) => new File([name], name, { type: "application/pdf" });
const png = (name: string, size = 10) => new File([new Uint8Array(size)], name, { type: "image/png" });
const saved = (file: File) => ({
  id: file.name, url: `/api/attachments/${file.name}`, filename: file.name, size: file.size, mimeType: file.type,
  category: file.type.startsWith("image/") ? "image" : "file",
});

describe("富文本里没传上去的文件", () => {
  let host: HTMLDivElement;
  let root: Root;
  const editor = () => mocks.editor!;
  const rows = () => Array.from(host.querySelectorAll<HTMLElement>("[data-failed-upload]"));
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  /** 正文按顺序写成文字，图片和附件写成 [文件名]。 */
  function body(): string {
    const parts: string[] = [];
    editor().state.doc.descendants((node) => {
      if (node.type.name === "image" || node.type.name === "video") parts.push(`[${String(node.attrs.src).split("/").pop()}]`);
      else if (node.isText) {
        const link = node.marks.find((mark) => mark.type.name === "link");
        parts.push(link ? `[${String(link.attrs.href).split("/").pop()}]` : node.text!);
      }
    });
    return parts.join("").replace(/\u00a0/g, "");
  }
  async function render(value = note, props: Partial<React.ComponentProps<typeof TiptapEditor>> = {}) {
    await act(async () => root.render(<TiptapEditor note={value} onUpdate={() => {}} {...props} />));
  }
  /** 光标放到第一段末尾。 */
  const atFirstParagraph = () => act(async () => { editor().commands.setTextSelection(4); });
  async function drop(...files: File[]) {
    const { view } = editor();
    const event = new Event("drop", { cancelable: true }) as DragEvent;
    Object.defineProperty(event, "dataTransfer", { value: { files } });
    await act(async () => { view.props.handleDrop!(view, event, view.state.selection.content(), false); });
  }
  async function paste(files: File[], data: Record<string, string> = {}) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { items: [], files, getData: (type: string) => data[type] || "" } });
    await act(async () => { editor().view.dom.dispatchEvent(event); });
  }
  async function press(text: string, from: ParentNode = host) {
    const button = Array.from(from.querySelectorAll("button")).find((item) => item.textContent === text);
    if (!button) throw new Error(`没有按钮：${text}`);
    await act(async () => { button.click(); });
  }
  /** 用工具栏按钮选文件；测试里直接把文件交给选择框。 */
  async function choose(title: string, ...files: File[]) {
    const open = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
      Object.defineProperty(this, "files", { configurable: true, value: files });
      this.dispatchEvent(new Event("change"));
    });
    await act(async () => { host.querySelector<HTMLButtonElement>(`button[title^="${title}"]`)!.click(); });
    open.mockRestore();
  }

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    await i18n.changeLanguage("zh-CN");
    vi.useFakeTimers();
    vi.clearAllMocks();
    localStorage.clear();
    vi.spyOn(console, "log").mockImplementation(() => {});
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
    mocks.upload.mockImplementation(async (_noteId: string, file: File) => saved(file));
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    await render();
  });
  afterEach(async () => {
    for (const id of [note.id, other.id]) getFailedUploads(id).forEach((item) => dropFailedUpload(item.id));
    await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  });

  it("DCC-003: 拖进来的文件没传上去时说明原因，连上后自动放回原来的位置", async () => {
    await atFirstParagraph();
    mocks.upload.mockRejectedValueOnce(unreachable());
    await drop(pdf("a.pdf"), pdf("b.pdf"));
    expect(body()).toBe("第一段[b.pdf]第二段");
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain("a.pdf");
    expect(rows()[0].textContent).toContain("连不上服务器，会自动重试");
    expect(host.textContent).not.toContain("附件已上传");
    expect(host.textContent).not.toContain("附件上传中");

    // 等待期间接着写，光标在第二段末尾。
    await act(async () => { editor().commands.insertContentAt(editor().state.doc.content.size - 1, "，继续写"); });
    const cursor = () => editor().state.doc.content.size - editor().state.selection.from;
    const before = cursor();
    await wait(5_000);
    expect(mocks.upload).toHaveBeenCalledTimes(3);
    expect(body()).toBe("第一段[a.pdf][b.pdf]第二段，继续写");
    expect(cursor()).toBe(before);
    expect(rows()).toEqual([]);
  });

  it("一次粘贴几个文件全部放进正文，顺序不变", async () => {
    await atFirstParagraph();
    await paste([png("1.png"), pdf("2.pdf"), png("3.png")]);
    expect(mocks.upload.mock.calls.map(([, file]) => file.name)).toEqual(["1.png", "2.pdf", "3.png"]);
    expect(body()).toBe("第一段[1.png][2.pdf][3.png]第二段");
  });

  it("粘贴的截图没传上去时不再一直显示正在上传", async () => {
    mocks.upload.mockRejectedValueOnce(refused(413, 5 * 1024 * 1024));
    await paste([png("shot.png")]);
    expect(host.textContent).not.toContain("正在上传图片");
    expect(rows()[0].textContent).toContain("文件超过服务器允许的大小（上限 5 MB）");
    // 同一个文件再传也是一样，只能移除。
    expect(Array.from(rows()[0].querySelectorAll("button"), (button) => button.textContent)).toEqual(["移除"]);
    await press("移除", rows()[0]);
    expect(rows()).toEqual([]);
    expect(body()).toBe("第一段第二段");
  });

  it("工具栏选的附件失败后点重试就行，不用重新选文件", async () => {
    await atFirstParagraph();
    mocks.upload.mockRejectedValueOnce(refused(401));
    await choose("上传新附件", pdf("合同.pdf"));
    expect(rows()[0].textContent).toContain("登录已过期，重新登录后点重试");
    await wait(600_000);
    expect(mocks.upload).toHaveBeenCalledTimes(1);

    await press("重试", rows()[0]);
    expect(mocks.upload).toHaveBeenCalledTimes(2);
    expect(mocks.upload.mock.calls[1][1]).toBe(mocks.upload.mock.calls[0][1]);
    expect(body()).toBe("第一段[合同.pdf]第二段");
    expect(rows()).toEqual([]);
  });

  it("DCC-006: 上传途中换了笔记，文件留给原来的笔记，回来后放到光标处", async () => {
    const info = vi.spyOn(toast, "info");
    let finish!: () => void;
    mocks.upload.mockImplementationOnce((_noteId: string, file: File) => new Promise((resolve) => { finish = () => resolve(saved(file)); }));
    await drop(pdf("慢.pdf"));
    await render(other);
    await act(async () => finish());
    expect(body()).toBe("另一篇");
    expect(rows()).toEqual([]);
    expect(info).toHaveBeenCalledWith("“慢.pdf”已上传。回到原来的笔记就能放进正文", expect.anything());

    await render(note);
    expect(rows()[0].textContent).toContain("已上传，还没放进正文");
    await act(async () => { editor().commands.setTextSelection(editor().state.doc.content.size - 1); });
    await press("放进正文", rows()[0]);
    expect(body()).toBe("第一段第二段[慢.pdf]");
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  });

  it("输入法还在组字时先不改正文", async () => {
    await atFirstParagraph();
    mocks.upload.mockRejectedValueOnce(unreachable());
    await drop(pdf("a.pdf"));
    const input = (editor().view as unknown as { input: { composing: boolean } }).input;
    input.composing = true;
    await wait(6_000);
    expect(mocks.upload).toHaveBeenCalledTimes(2);
    expect(body()).toBe("第一段第二段");
    input.composing = false;
    await wait(200);
    expect(body()).toBe("第一段[a.pdf]第二段");
  });

  it("连不上服务器时小图直接写进正文，大图留下重传", async () => {
    await atFirstParagraph();
    mocks.upload.mockRejectedValue(unreachable());
    const info = vi.spyOn(toast, "info");
    vi.useRealTimers(); // FileReader 不走假计时器
    await choose("插入图片", png("小图.png"));
    await vi.waitFor(() => expect(editor().getHTML()).toContain("data:image/png;base64"));
    expect(info).toHaveBeenCalledWith("没连上服务器，图片已直接放进正文，随笔记一起保存");
    expect(rows()).toEqual([]);
    await choose("插入图片", png("大图.png", 300 * 1024));
    await act(async () => undefined);
    expect(rows()[0].textContent).toContain("大图.png");
  });

  it("图文一起粘贴时保留文字，不会只剩剪贴板附带的预览图", async () => {
    await atFirstParagraph();
    await paste([png("预览.png")], {
      "text/plain": "正文一\n正文二",
      "text/html": '<p>正文一</p><p><img src="https://example.com/1.png"></p><p>正文二</p>',
    });
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(editor().getText()).toContain("正文一");
    expect(editor().getText()).toContain("正文二");
    expect(editor().getHTML()).toContain("https://example.com/1.png");
  });

  it("只读时不显示列表，访客没有重传列表", async () => {
    const failed = vi.spyOn(toast, "error");
    mocks.upload.mockRejectedValue(refused(403));
    await drop(pdf("a.pdf"));
    expect(rows()[0].textContent).toContain("你没有往这篇笔记上传附件的权限");
    await render(note, { editable: false });
    expect(rows()).toEqual([]);
    dropFailedUpload(getFailedUploads(note.id)[0].id);

    await render(note, { isGuest: true });
    await drop(pdf("b.pdf"));
    expect(rows()).toEqual([]);
    expect(getFailedUploads(note.id)).toEqual([]);
    expect(failed).toHaveBeenCalledWith("文件没有传上去：你没有往这篇笔记上传附件的权限");
  });
});
