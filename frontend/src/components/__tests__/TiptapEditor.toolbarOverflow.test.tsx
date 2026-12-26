import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";

vi.mock("@/lib/api", () => ({
  api: { aiPrompts: { list: async () => ({ items: [] }) } },
  getServerUrl: () => "", getCurrentWorkspace: () => null, resolveAttachmentUrl: (url: string) => url,
}));
vi.mock("@/lib/aiConnection", () => ({ useAIConnectionAvailable: () => false }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: {} }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("@/components/TagInput", () => ({ default: () => null }));
import i18n from "@/i18n";
import { writeEditorExperiencePrefs, COMPACT_HIDDEN_TOOLBAR_GROUPS } from "@/lib/editorExperiencePreferences";
import TiptapEditor from "../TiptapEditor";

const note = {
  id: "toolbar", userId: "owner", notebookId: "book", workspaceId: null, title: "工具栏",
  content: JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] }),
  contentText: "", contentFormat: "tiptap-json", version: 1, tags: [], isTrashed: 0,
} as unknown as Note;

describe("富文本工具栏放不下时把低频按钮收进“更多”", () => {
  let host: HTMLDivElement;
  let root: Root;
  let toolbarWidth = 712;
  let resized: Array<() => void> = [];

  const toolbar = () => host.querySelector<HTMLElement>('[data-mobile-editor-toolbar="expanded"]')!;
  const button = (title: string) => toolbar().querySelector<HTMLButtonElement>(`button[title="${title}"]`);
  const more = () => button("更多");
  const shown = () => ["加粗", "无序列表", "引用", "左对齐", "插入原生思维导图"].filter((title) => button(title));
  const settle = async () => { for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
  async function open(noteId = "toolbar") {
    await act(async () => root.render(<TiptapEditor key={noteId} note={{ ...note, id: noteId }} onUpdate={() => {}} />));
    await settle();
  }

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    localStorage.clear();
    writeEditorExperiencePrefs({ hiddenToolbarGroups: [] });
    toolbarWidth = 712;
    resized = [];
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal("ResizeObserver", class {
      constructor(private notify: () => void) {}
      observe(element: Element) { if (element === toolbar()) resized.push(this.notify); }
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const measure = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.matches('[data-mobile-editor-toolbar="expanded"]') ? new DOMRect(0, 0, toolbarWidth, 80) : measure.call(this);
    });
    await i18n.changeLanguage("zh-CN");
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("点“更多”原位展开，换一篇笔记仍保持展开，再点收起", async () => {
    await open();
    expect(shown()).toEqual(["加粗", "无序列表"]);
    expect(more()!.getAttribute("aria-expanded")).toBe("false");

    await act(async () => more()!.click());
    expect(shown()).toEqual(["加粗", "无序列表", "引用", "左对齐", "插入原生思维导图"]);
    expect(more()!.getAttribute("aria-expanded")).toBe("true");

    await open("another");
    expect(shown()).toHaveLength(5);
    await act(async () => more()!.click());
    expect(shown()).toEqual(["加粗", "无序列表"]);
  });

  it("够宽时全部显示；拖窄后收起，拖宽后恢复", async () => {
    toolbarWidth = 968;
    await open();
    expect(shown()).toHaveLength(5);
    expect(more()).toBeNull();

    toolbarWidth = 588;
    await act(async () => resized.forEach((notify) => notify()));
    expect(shown()).toEqual(["加粗", "无序列表"]);
    toolbarWidth = 968;
    await act(async () => resized.forEach((notify) => notify()));
    expect(shown()).toHaveLength(5);
  });

  it("自己关掉的分组不会因为“更多”又冒出来；没有可收的就不显示“更多”", async () => {
    writeEditorExperiencePrefs({ hiddenToolbarGroups: ["indentAlign"] });
    await open();
    await act(async () => more()!.click());
    expect(shown()).toEqual(["加粗", "无序列表", "引用", "插入原生思维导图"]);

    await act(async () => { writeEditorExperiencePrefs({ hiddenToolbarGroups: [...COMPACT_HIDDEN_TOOLBAR_GROUPS] }); });
    expect(shown()).toEqual(["加粗", "无序列表"]);
    expect(more()).toBeNull();
  });
});
