// @vitest-environment jsdom
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";
import type { NoteEditorHandle, NoteEditorUpdatePayload } from "@/components/editors/types";

vi.mock("react-i18next", () => ({ initReactI18next: { type: "3rdParty", init() {} }, useTranslation: () => ({
  t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue || key,
  i18n: { language: "zh-CN", on() {}, off() {} },
}) }));
vi.mock("@/lib/api", () => ({ api: {}, getServerUrl: () => "", getCurrentWorkspace: () => null }));
const blockPatch = vi.hoisted(() => ({ patch: vi.fn(), actions: null as unknown }));
vi.mock("@/lib/blockPatchApi", () => ({ createBlockPatchOperationId: () => "operation", patchMarkdownBlocks: blockPatch.patch }));
vi.mock("@/store/AppContext", () => ({ useAppActions: () => blockPatch.actions }));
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
import MarkdownEditorAdapter from "../MarkdownEditor";
import LargeMarkdownSafeEditor from "../LargeMarkdownSafeEditor";
import { applyEditorUpdateToNote } from "@/lib/editorSplitMirror";
import { resolveConfirmedTiptapContent } from "@/lib/editorSyncGuards";

/** 服务端保存时给没有块 ID 的行补上隐藏标记，返回的正文与发出的不逐字相同。 */
const withBlockIds = (content: string) => content
  .split("\n")
  .map((line, index) => (line && !line.includes("^blk_") ? `${line} ^blk_0000000${index}-0000-4000-8000-000000000000` : line))
  .join("\n");

function makeNote(id: string, content: string, version = 1): Note {
  return {
    id, userId: "owner", notebookId: "book", workspaceId: null,
    title: "自动保存", content, contentText: content, contentFormat: "markdown",
    version, tags: [], isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0,
    trashedAt: null, sortOrder: 0, createdAt: "", updatedAt: "",
  } as unknown as Note;
}

describe.each([
  ["Markdown 编辑器", MarkdownEditor, 500],
  ["大文档 Markdown 编辑器", LargeMarkdownSafeEditor, 1200],
] as const)("%s 自动保存的回声不覆盖新输入", (_name, Component, autosaveMs) => {
  let container: HTMLDivElement;
  let root: Root;
  let emitted: NoteEditorUpdatePayload[];
  let handle: NoteEditorHandle | null;
  let current: Note;
  let setNote: React.Dispatch<React.SetStateAction<Note>>;
  let echoImmediately: boolean;

  /** 与 EditorPane.handleUpdate 相同：收到正文后先同步写回 activeNote，再等服务端确认。 */
  function Host({ initial }: { initial: Note }) {
    const [note, update] = useState(initial);
    current = note;
    setNote = update;
    return (
      <Component
        ref={(next: NoteEditorHandle | null) => { handle = next; }}
        note={note}
        onUpdate={(data) => {
          emitted.push(data);
          if (echoImmediately) echo(data);
        }}
      />
    );
  }

  const echo = (data: NoteEditorUpdatePayload) => setNote((note) => applyEditorUpdateToNote(note, data));
  /** 与 EditorPane 收到保存结果相同：先登记确认，再写回服务端正文和新版本号。 */
  const confirmSave = (data: NoteEditorUpdatePayload, version: number, serverContent = data.content!) => {
    const { content, preserveLocalEditor } = resolveConfirmedTiptapContent({
      serverContent,
      sentContent: data.content!,
      editorSnapshot: handle!.getSnapshot!(),
      fallbackContentText: "",
    });
    if (data._saveGeneration) {
      handle!.acknowledgeSave?.({ noteId: current.id, version, content, saveGeneration: data._saveGeneration, preserveLocalEditor });
    }
    setNote((note) => ({ ...note, version, content }));
  };

  const view = () => EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
  const text = () => view().state.doc.toString();
  const type = (value: string) => view().dispatch({ changes: { from: view().state.doc.length, insert: value } });
  const savedTexts = () => emitted.map((data) => data.content);
  const autosave = () => act(async () => { vi.advanceTimersByTime(autosaveMs); });
  /** 自动保存刚把正文交给父组件、React 还没渲染回来时又输入。 */
  const typeWhileEchoIsPending = (value: string) => act(async () => {
    vi.advanceTimersByTime(autosaveMs);
    type(value);
  });

  async function mount(note: Note) {
    await act(async () => { root.render(<Host initial={note} />); });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  }

  /** 打开空笔记，自动保存「甲」，在回声到达前输入「乙」。 */
  async function typeThroughAutosave(id: string) {
    await mount(makeNote(id, ""));
    await act(async () => { type("甲"); });
    await typeWhileEchoIsPending("乙");
    expect(savedTexts()).toEqual(["甲"]);
    expect(text()).toBe("甲乙");
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    emitted = [];
    handle = null;
    echoImmediately = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  if (Component === MarkdownEditor) {
    it("标题输入法候选回车不触发失焦保存，完成后再回车进入正文", async () => {
      await mount(makeNote("ime-title", "原文"));
      const title = container.querySelector<HTMLTextAreaElement>("[data-markdown-mobile-title] textarea")!;
      const enter = () => new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      await act(async () => {
        title.focus();
        title.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        title.dispatchEvent(enter());
      });
      expect(document.activeElement).toBe(title);
      expect(emitted).toHaveLength(0);
      await act(async () => {
        title.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
        title.dispatchEvent(enter());
      });
      expect(document.activeElement).toBe(view().contentDOM);
      expect(text()).toBe("原文");
    });
  }

  it("开头是录音、图片等 HTML 的笔记，反复打开和保存都不改动原文", async () => {
    let saved = '<audio controls src="/api/attachments/voice"></audio>\n\n![照片_1](/api/attachments/photo) @[video](/api/attachments/clip "a_b.mp4")\n\n[链接](https://example.com/a_b)';
    for (const [index, typed] of ["一", "二", "三"].entries()) {
      await act(async () => { root.unmount(); });
      root = createRoot(container);
      await mount(makeNote(`html-first-${index}`, saved));
      expect(text()).toBe(saved);
      await act(async () => { type(typed); });
      await autosave();
      expect(savedTexts().pop()).toBe(`${saved}${typed}`);
      saved += typed;
      vi.useRealTimers();
    }
  });

  it("发出后、回声到达前输入的字留在屏幕上，并随下一次自动保存写出", async () => {
    await typeThroughAutosave("echo");

    await autosave();
    expect(savedTexts()).toEqual(["甲", "甲乙"]);
    expect(text()).toBe("甲乙");
  });

  it("连续多次发出、回声逐个晚到时都不回退", async () => {
    echoImmediately = false;
    await mount(makeNote("late-echo", ""));
    await act(async () => { type("甲"); });
    await typeWhileEchoIsPending("乙");
    await autosave();
    expect(savedTexts()).toEqual(["甲", "甲乙"]);

    await act(async () => { echo(emitted[0]); });
    expect(text()).toBe("甲乙");
    await act(async () => {
      echo(emitted[1]);
      type("丙");
    });
    expect(text()).toBe("甲乙丙");

    await autosave();
    expect(savedTexts()).toEqual(["甲", "甲乙", "甲乙丙"]);
  });

  it("服务端补了块 ID 的确认：已有新输入就不采用，停下来之后再采用", async () => {
    await mount(makeNote("normalized", ""));
    await act(async () => { type("甲"); });
    await autosave();

    await act(async () => {
      confirmSave(emitted[0], 2, withBlockIds(emitted[0].content!));
      type("乙");
    });
    expect(text()).toBe("甲乙");

    await autosave();
    expect(savedTexts()).toEqual(["甲", "甲乙"]);
    await act(async () => { confirmSave(emitted[1], 3, withBlockIds(emitted[1].content!)); });
    expect(text()).toBe(withBlockIds("甲乙"));
  });

  it("较早一次保存的确认晚到时不回退", async () => {
    await mount(makeNote("late-ack", ""));
    await act(async () => { type("甲"); });
    await autosave();
    await act(async () => { type("乙"); });
    await autosave();

    await act(async () => { confirmSave(emitted[0], 2, withBlockIds("甲")); });
    expect(text()).toBe("甲乙");
  });

  it("列表菜单用请求前的旧笔记写回时，保留已经确认的输入", async () => {
    await mount(makeNote("stale-closure", ""));
    await act(async () => { type("甲"); });
    await autosave();
    await act(async () => { confirmSave(emitted[0], 2); });
    const beforeRequest = current;

    await act(async () => { type("乙"); });
    await autosave();
    await act(async () => { confirmSave(emitted[1], 3); });
    await act(async () => { setNote({ ...beforeRequest, isPinned: 1 }); });
    expect(text()).toBe("甲乙");
  });

  describe("来自外部的正文仍然替换编辑器内容", () => {
    async function expectReplacedBy(expected: string) {
      expect(text()).toBe(expected);
      const savesBefore = emitted.length;
      await autosave();
      expect(emitted).toHaveLength(savesBefore);

      await act(async () => { type("续"); });
      await autosave();
      expect(savedTexts().pop()).toBe(`${expected}续`);
    }

    it("别的设备同步过来的修改", async () => {
      await typeThroughAutosave("remote");
      await autosave();
      await act(async () => { setNote((note) => ({ ...note, version: 5, content: "另一台设备" })); });
      await expectReplacedBy("另一台设备");
    });

    it("恢复到本机早先写出过的历史版本", async () => {
      await typeThroughAutosave("restore");
      await act(async () => {
        handle!.discardPending!();
        setNote((note) => ({ ...note, version: 9, content: "" }));
      });
      await expectReplacedBy("");
    });

    it("切换到正文相同的另一篇笔记，旧笔记的输入不会写进新笔记", async () => {
      await typeThroughAutosave("note-a");
      await act(async () => { setNote(makeNote("note-b", emitted[0].content!, 3)); });
      await expectReplacedBy("甲");
      expect(emitted[emitted.length - 1]._noteId).toBe("note-b");
    });
  });
});

describe("Markdown 块级保存的确认不覆盖排队中的输入", () => {
  let container: HTMLDivElement;
  let root: Root;
  let emitted: NoteEditorUpdatePayload[];
  let confirmPatch: (result: unknown) => void;

  function Host({ initial }: { initial: Note }) {
    const [note, setNote] = useState(initial);
    blockPatch.actions ??= {
      updateActiveNote: (patch: Partial<Note>) => setNote((current) => ({ ...current, ...patch })),
      updateNoteInList() {},
      updateNoteTab() {},
      setSyncStatus() {},
      setLastSynced() {},
    };
    return <MarkdownEditorAdapter note={note} onUpdate={(data) => { emitted.push(data); }} />;
  }

  const view = () => EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
  const insert = (from: number, value: string) => act(async () => { view().dispatch({ changes: { from, insert: value } }); });
  const autosave = () => act(async () => { vi.advanceTimersByTime(500); });

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    emitted = [];
    blockPatch.actions = null;
    blockPatch.patch.mockReset();
    blockPatch.patch.mockImplementation(() => new Promise((resolve) => { confirmPatch = resolve; }));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("服务端返回的正文与发出的不同，也不抹掉排队中的新输入", async () => {
    await act(async () => { root.render(<Host initial={makeNote("patched", "甲 ^blk_aaaaaa01")} />); });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    await insert(1, "乙");
    await autosave();
    expect(blockPatch.patch).toHaveBeenCalledTimes(1);
    await insert(2, "丙");
    await autosave();

    await act(async () => {
      confirmPatch({ content: "甲乙 ^blk_server99", contentText: "甲乙", title: "自动保存", version: 2, updatedAt: "" });
    });
    expect(view().state.doc.toString()).toBe("甲乙丙 ^blk_aaaaaa01");
    expect(emitted.map((data) => data.content)).toEqual(["甲乙丙 ^blk_aaaaaa01"]);
  });
});
