import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import type { Note } from "@/types";

const mocks = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("@/lib/api", () => ({
  api: { aiPrompts: { list: async () => ({ items: [] }) }, attachments: { upload: mocks.upload } },
  getServerUrl: () => "", getCurrentWorkspace: () => null, resolveAttachmentUrl: (url: string) => url,
}));
vi.mock("@/lib/aiConnection", () => ({ useAIConnectionAvailable: () => false }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: {} }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("../ResizableImageView", () => ({ createResizableImageNodeView: () => () => ({ dom: document.createElement("img") }) }));
vi.mock("@/components/TagInput", () => ({ default: () => null }));
import TiptapEditor from "../TiptapEditor";
import i18n from "@/i18n";
import { toast } from "@/lib/toast";

const note = {
  id: "voice-note", userId: "owner", notebookId: "book", workspaceId: null, title: "语音",
  content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "正文" }] }] }),
  contentText: "正文", contentFormat: "tiptap-json", version: 1, tags: [], isTrashed: 0,
} as unknown as Note;

describe("富文本工具栏：录音是独立按钮", () => {
  let host: HTMLDivElement;
  let root: Root;
  let voiceRequests: Array<{ noteId: string }>;
  let pickedInputs: HTMLInputElement[];

  const onVoiceRecord = (event: Event) => { voiceRequests.push((event as CustomEvent).detail); };
  const flush = async () => { for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
  const buttons = (title: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].filter((element) => element.getAttribute("title") === title);
  const recordButton = () => buttons(i18n.t("voice.record"));
  const attachButton = () => buttons(i18n.t("tiptap.uploadAndInsertAttachment"));
  async function render(props: Partial<React.ComponentProps<typeof TiptapEditor>> = {}) {
    await act(async () => root.render(<TiptapEditor note={note} onUpdate={() => {}} {...props} />));
    await flush();
  }

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => null });
    // 记录被点击的文件选择器，避免 jsdom 真的弹文件对话框。
    pickedInputs = [];
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) { pickedInputs.push(this); });
    voiceRequests = [];
    window.addEventListener("nowen:voice-record", onVoiceRecord);
    await i18n.changeLanguage("zh-CN");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    window.removeEventListener("nowen:voice-record", onVoiceRecord);
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("麦克风按钮紧挨在回形针后面，点击直接发起录音，不弹菜单", async () => {
    await render();
    expect(recordButton()).toHaveLength(1);
    expect(attachButton()).toHaveLength(1);
    const [record] = recordButton();
    expect(attachButton()[0].nextElementSibling).toBe(record);
    expect(record.hasAttribute("aria-haspopup")).toBe(false);
    expect(record.disabled).toBe(false);

    await act(async () => record.click());
    expect(voiceRequests).toEqual([expect.objectContaining({ noteId: "voice-note" })]);
    expect(pickedInputs).toHaveLength(0);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });

  it("回形针直接打开文件选择器，不再展开菜单，也不会触发录音", async () => {
    await render();
    await act(async () => attachButton()[0].click());
    expect(pickedInputs).toHaveLength(1);
    expect(pickedInputs[0].type).toBe("file");
    expect(voiceRequests).toEqual([]);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });

  it("点工具栏按钮不抢编辑器焦点：聚焦状态下上传附件，链接照常插入且不误报上传失败", async () => {
    mocks.upload.mockResolvedValue({ id: "att-1", url: "/api/attachments/att-1", filename: "手册.pdf", mimeType: "application/pdf", size: 3_400_000, category: "file" });
    const success = vi.spyOn(toast, "success");
    const failure = vi.spyOn(toast, "error");
    const onUpdate = vi.fn();
    await render({ onUpdate, note: { ...note, content: JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] }), contentText: "" } as unknown as Note });
    const editor = (host.querySelector(".tiptap") as HTMLElement & { editor: Editor }).editor;
    // jsdom 不会聚焦 contenteditable；真实使用时点工具栏按钮不抢焦点，此刻编辑器就是聚焦的。
    vi.spyOn(editor.view, "hasFocus").mockReturnValue(true);
    await act(async () => { editor.commands.setTextSelection(1); });

    await act(async () => attachButton()[0].click());
    Object.defineProperty(pickedInputs[0], "files", { configurable: true, value: [new File(["%PDF"], "手册.pdf", { type: "application/pdf" })] });
    await act(async () => { pickedInputs[0].dispatchEvent(new Event("change")); });
    await vi.waitFor(() => expect(success).toHaveBeenCalledWith(i18n.t("tiptap.attachmentUploaded")));

    // 显式复现光标移动后只留下待用链接标记的情况，不依赖表情扩展是否替换 📎。
    await act(async () => {
      const { state, view } = editor;
      const cursor = TextSelection.atStart(state.doc);
      const link = state.schema.marks.link.create({ href: "/api/attachments/att-1" });
      view.dispatch(state.tr.setSelection(cursor).setStoredMarks([link]));
    });
    expect(editor.state.storedMarks?.map((mark) => mark.type.name)).toEqual(["link"]);
    expect(editor.state.selection.$from.marks()).toEqual([]);
    expect(failure).not.toHaveBeenCalled();
    expect(mocks.upload).toHaveBeenCalledWith("voice-note", expect.objectContaining({ name: "手册.pdf" }));
    expect(editor.getHTML()).toContain('href="/api/attachments/att-1"');
    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
      _noteId: "voice-note",
      content: expect.stringContaining("/api/attachments/att-1"),
    })));
    expect(onUpdate).toHaveBeenCalledOnce();
  });

  it.each([
    ["访客", { isGuest: true }, note],
    ["只读", { editable: false }, note],
    ["回收站笔记", {}, { ...note, isTrashed: 1 } as unknown as Note],
  ])("%s里录音按钮不可用，点击不会发起录音", async (_label, props, current) => {
    await render({ ...props, note: current });
    const [record] = recordButton();
    expect(record).toBeDefined();
    expect(record.disabled).toBe(true);
    await act(async () => record.click());
    expect(voiceRequests).toEqual([]);
  });
});
