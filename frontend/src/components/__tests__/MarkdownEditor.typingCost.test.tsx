// @vitest-environment jsdom
import React, { act, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";
import type { NoteEditorHeading } from "@/components/editors/types";

vi.mock("react-i18next", () => ({ initReactI18next: { type: "3rdParty", init() {} }, useTranslation: () => ({
  t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue || key,
  i18n: { language: "zh-CN", on() {}, off() {} },
}) }));
vi.mock("@/lib/api", () => ({ api: {}, getServerUrl: () => "", getCurrentWorkspace: () => null }));
vi.mock("@/store/AppContext", () => ({ useAppActions: () => ({}) }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: { markdownDefaultViewMode: "source" } }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("@/components/MarkdownPreview", () => ({ MarkdownPreview: () => null }));
vi.mock("@/components/AttachmentLibraryPicker", () => ({ default: () => null }));
vi.mock("@/components/TagInput", () => ({ default: () => null }));
vi.mock("@/components/NoteLinkExtension", () => ({ NoteLinkMenu: () => null }));
vi.mock("@/lib/markdownAnalysisClient", () => ({ createMarkdownAnalysisController: () => ({ analyze: () => 1, destroy() {} }) }));

import MarkdownEditor from "../MarkdownEditor";
import { OutlinePanel } from "../editorPane/OutlinePanel";
import { createHeadingsStore } from "../editorPane/headingsStore";

const makeNote = (id: string, content: string) => ({
  id, userId: "owner", notebookId: "book", workspaceId: null, title: "输入开销", content, contentText: content, contentFormat: "markdown",
  version: 1, tags: [], isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0, trashedAt: null, sortOrder: 0, createdAt: "", updatedAt: "",
}) as unknown as Note;

describe("Markdown 编辑器输入时的额外开销", () => {
  let container: HTMLDivElement;
  let root: Root;
  let headings: NoteEditorHeading[][];
  let renders: number;

  const show = (note: Note) => act(async () => {
    root.render(
      <Profiler id="editor" onRender={() => { renders += 1; }}>
        <MarkdownEditor note={note} onUpdate={() => {}} onHeadingsChange={(next) => { headings.push(next); }} />
      </Profiler>,
    );
  });
  const view = () => EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
  const type = (value: string) => act(async () => { view().dispatch({ changes: { from: view().state.doc.length, insert: value } }); });
  const wait = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
  const counts = () => container.querySelector("[data-markdown-mobile-status]")!.textContent;
  const titles = () => headings.at(-1)?.map((heading) => heading.text);

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    headings = [];
    renders = 0;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("连续输入不重画编辑器也不扫描全文，停顿后字数和大纲一次更新到最新", async () => {
    await show(makeNote("a", "# 第一章\n\n正文"));
    expect(titles()).toEqual(["第一章"]);
    expect(counts()).toContain("7tiptap.chars");
    headings = [];
    renders = 0;

    for (const character of "\n\n# 二") { await type(character); await wait(50); }
    expect(renders).toBe(0);
    expect(headings).toEqual([]);

    await wait(250);
    expect(headings).toHaveLength(1);
    expect(titles()).toEqual(["第一章", "二"]);
    expect(counts()).toContain("9tiptap.chars");
  });

  it("一直有输入时最多三秒也会更新一次", async () => {
    await show(makeNote("a", ""));
    headings = [];
    await type("# 标题");
    for (let elapsed = 0; elapsed < 2_800; elapsed += 100) { await wait(100); await type("字"); }
    expect(headings).toEqual([]);
    for (let elapsed = 0; elapsed < 300; elapsed += 100) { await wait(100); await type("字"); }
    expect(headings).toHaveLength(1);
  });

  it("切换笔记时立即更新，正文没变就不重复扫描", async () => {
    await show(makeNote("a", "# 甲"));
    await type("乙");
    await show(makeNote("b", "# 丙"));
    expect(titles()).toEqual(["丙"]);
    expect(counts()).toContain("1tiptap.chars");
    const scans = headings.length;

    // 等待中的旧笔记扫描已经取消；只改了标题或版本号时正文不变，也不重扫。
    await wait(1_000);
    await show({ ...makeNote("b", "# 丙"), version: 2, updatedAt: "later" } as Note);
    expect(headings).toHaveLength(scans);
  });

  it("大纲变化只重画大纲面板", async () => {
    const store = createHeadingsStore();
    let paneRenders = 0;
    const Pane = () => {
      paneRenders += 1;
      return <OutlinePanel headingsStore={store} width={224} onSelect={() => {}} onClose={() => {}} onResizeStart={() => {}} onResetWidth={() => {}} />;
    };
    await act(async () => { root.render(<Pane />); });
    expect(container.textContent).toContain("editor.noHeadings");
    paneRenders = 0;

    await act(async () => { store.set([{ id: "h-0", level: 1, text: "第一章", pos: 0 }]); });
    expect(container.textContent).toContain("第一章");
    expect(paneRenders).toBe(0);
    const button = container.querySelector("button[title='第一章']");
    // 内容相同的新数组不触发更新。
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    store.set([{ id: "h-0", level: 1, text: "第一章", pos: 0 }]);
    expect(listener).not.toHaveBeenCalled();
    stop();
    expect(container.querySelector("button[title='第一章']")).toBe(button);
  });
});
