// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";

vi.mock("react-i18next", () => ({ initReactI18next: { type: "3rdParty", init() {} }, useTranslation: () => ({
  t: (key: string) => key,
  i18n: { language: "zh-CN", on() {}, off() {} },
}) }));
vi.mock("@/lib/api", () => ({
  api: { aiPrompts: { list: async () => ({ items: [] }) } },
  getServerUrl: () => "", getCurrentWorkspace: () => null,
}));
vi.mock("@/lib/aiConnection", () => ({ useAIConnectionAvailable: () => false }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: { markdownDefaultViewMode: "source" } }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("@/components/MarkdownPreview", () => ({ MarkdownPreview: () => null }));
vi.mock("@/components/AttachmentLibraryPicker", () => ({ default: () => null }));
vi.mock("@/components/TagInput", () => ({ default: () => null }));
vi.mock("@/components/NoteLinkExtension", () => ({ NoteLinkMenu: () => null }));
vi.mock("@/lib/markdownAnalysisClient", () => ({
  createMarkdownAnalysisController: () => ({ analyze: () => 1, destroy() {} }),
}));
import MarkdownEditor from "../MarkdownEditorImpl";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const note: Note = {
  id: "voice-note", userId: "owner", notebookId: "book", workspaceId: null,
  title: "语音", content: "正文", contentText: "正文", contentFormat: "markdown",
  isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0,
  trashedAt: null, version: 1, sortOrder: 0, createdAt: "", updatedAt: "",
};

describe("Markdown 工具栏：录音是独立按钮", () => {
  let host: HTMLDivElement;
  let root: Root;
  let voiceRequests: Array<{ noteId: string }>;
  let pickedInputs: HTMLInputElement[];

  const onVoiceRecord = (event: Event) => { voiceRequests.push((event as CustomEvent).detail); };
  const buttons = (title: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].filter((element) => element.getAttribute("title") === title);
  const recordButton = () => buttons("voice.record");
  const attachButton = () => buttons("tiptap.uploadAndInsertAttachment");
  async function render(props: Partial<React.ComponentProps<typeof MarkdownEditor>> = {}) {
    await act(async () => root.render(<MarkdownEditor note={note} onUpdate={() => {}} {...props} />));
  }

  beforeEach(() => {
    vi.clearAllMocks();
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

  it.each([
    ["访客", { isGuest: true }, note],
    ["回收站笔记", {}, { ...note, isTrashed: 1 } as Note],
  ])("%s里录音按钮不可用，点击不会发起录音", async (_label, props, current) => {
    await render({ ...props, note: current });
    const [record] = recordButton();
    expect(record).toBeDefined();
    expect(record.disabled).toBe(true);
    await act(async () => record.click());
    expect(voiceRequests).toEqual([]);
  });

  it("只读时整条编辑工具栏不渲染，没有录音入口", async () => {
    await render({ editable: false });
    expect(recordButton()).toHaveLength(0);
    expect(attachButton()).toHaveLength(0);
  });
});
