import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/react";
import type { Note } from "@/types";
import type { NoteEditorHandle, NoteEditorUpdatePayload } from "@/components/editors/types";

vi.mock("@/lib/api", () => ({
  api: { aiPrompts: { list: async () => ({ items: [] }) }, attachments: { upload: vi.fn() } },
  getServerUrl: () => "",
  getCurrentWorkspace: () => null,
  resolveAttachmentUrl: (url: string) => url,
}));
vi.mock("@/lib/aiConnection", () => ({ useAIConnectionAvailable: () => false }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: {} }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("../ResizableImageView", () => ({
  createResizableImageNodeView: () => () => ({ dom: document.createElement("span") }),
}));
vi.mock("@/components/TagInput", () => ({ default: () => null }));

import TiptapEditor from "../TiptapEditor";
import { applyEditorUpdateToNote } from "@/lib/editorSplitMirror";
import { resolveConfirmedTiptapContent } from "@/lib/editorSyncGuards";
import i18n from "@/i18n";

const AUTOSAVE_MS = 500;

const bodyOf = (...lines: string[]) => JSON.stringify({
  type: "doc",
  content: lines.map((text, index) => ({
    type: "paragraph",
    attrs: { blockId: `blk_autosave${index}` },
    ...(text ? { content: [{ type: "text", text }] } : {}),
  })),
});
/** 服务端保存时可能补齐或改写块 ID，返回的正文与发出的不逐字相同。 */
const withServerBlockIds = (content: string) => content.replace(/blk_autosave/g, "blk_server");

function makeNote(id: string, content: string, version = 1): Note {
  return {
    id,
    userId: "owner",
    notebookId: "book",
    workspaceId: null,
    title: "自动保存",
    content,
    contentText: "",
    contentFormat: "tiptap-json",
    version,
    tags: [],
    isTrashed: 0,
  } as unknown as Note;
}

describe("TiptapEditor 自动保存的回声不覆盖新输入", () => {
  let container: HTMLDivElement;
  let root: Root;
  let emitted: NoteEditorUpdatePayload[];
  let handle: NoteEditorHandle | null;
  let current: Note;
  let setNote: React.Dispatch<React.SetStateAction<Note>>;
  let echoImmediately: boolean;

  /** 与 EditorPane.handleUpdate 相同：收到正文后先同步写回 activeNote，再等服务端确认。 */
  function Host({ initial, editable = true }: { initial: Note; editable?: boolean }) {
    const [note, update] = useState(initial);
    current = note;
    setNote = update;
    return (
      <TiptapEditor
        ref={(next) => { handle = next; }}
        note={note}
        editable={editable}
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
    handle!.acknowledgeSave!({
      noteId: current.id,
      version,
      content,
      saveGeneration: data._saveGeneration!,
      preserveLocalEditor,
    });
    setNote((note) => ({ ...note, version, content }));
  };

  const editor = () => (container.querySelector(".tiptap") as HTMLElement & { editor: Editor }).editor;
  const titleInput = () => container.querySelector("textarea") as HTMLTextAreaElement;
  const text = () => editor().getText({ blockSeparator: "\n" });
  const type = (value: string) => {
    const { state, view } = editor();
    view.dispatch(state.tr.insertText(value, state.doc.content.size - 1));
  };
  const textOf = (content: string | undefined) => {
    const doc = JSON.parse(String(content)) as { content: Array<{ content?: Array<{ text: string }> }> };
    return doc.content.map((node) => (node.content ?? []).map((child) => child.text).join("")).join("\n");
  };
  const savedTexts = () => emitted.map((data) => textOf(data.content));
  /** setContent 之后要过一帧才重新接受用户编辑。 */
  const nextFrame = () => act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  const autosave = () => act(async () => { vi.advanceTimersByTime(AUTOSAVE_MS); });

  /**
   * 复现窗口：自动保存刚把正文交给父组件，React 还没把它渲染回来，用户又敲了字。
   * act 会把渲染推迟到回调结束，所以先触发定时器、再输入，顺序是确定的。
   */
  const typeWhileEchoIsPending = (value: string) => act(async () => {
    vi.advanceTimersByTime(AUTOSAVE_MS);
    type(value);
  });

  async function mount(note: Note) {
    await act(async () => { root.render(<Host initial={note} />); });
    for (let i = 0; i < 4; i += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }
    await nextFrame();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  }

  /** 打开空笔记，自动保存「甲」，在回声到达前输入「乙」。修复前「乙」在这一步就消失。 */
  async function typeThroughAutosave(id: string) {
    await mount(makeNote(id, bodyOf("")));
    await act(async () => { type("甲"); });
    await typeWhileEchoIsPending("乙");
    expect(savedTexts()).toEqual(["甲"]);
    expect(text()).toBe("甲乙");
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
    await i18n.changeLanguage("zh-CN");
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

  it("DCC-011: 打开带旧手机本机路径的笔记不触发保存，编辑后保存成稳定地址", async () => {
    const content = JSON.stringify({ type: "doc", content: [
      { type: "image", attrs: { src: "https://localhost/_capacitor_file_/data/user/0/com.nowen.note/files/attachments/0123456789abcdef/123e4567-e89b-42d3-a456-426614174216" } },
      { type: "paragraph", attrs: { blockId: "blk_autosave0" }, content: [{ type: "text", text: "甲" }] },
    ] });
    await mount(makeNote("old-path", content));
    await autosave(); await autosave();
    expect(emitted).toHaveLength(0);
    await act(async () => { type("乙"); });
    await autosave();
    expect(emitted).toHaveLength(1);
    expect(emitted[0].content).toContain('"/api/attachments/123e4567-e89b-42d3-a456-426614174216"');
    expect(emitted[0].content).not.toContain("_capacitor_file_");
  });

  it.each([10_000, 100_000])("长文 %i 字连续输入复用未修改段落，自动保存一次后可切换笔记", async (size) => {
    const lines = Array.from({ length: size / 100 }, (_, index) => String(index).padEnd(100, "文"));
    await mount(makeNote("long", bodyOf(...lines)));
    const firstParagraph = editor().state.doc.firstChild;
    const firstElement = editor().view.dom.querySelector("p");
    expect(firstElement).not.toBeNull();

    const suffix = "连续输入测试";
    for (const character of suffix) {
      await act(async () => { type(character); });
      expect(editor().state.doc.firstChild).toBe(firstParagraph);
      expect(editor().view.dom.querySelector("p")).toBe(firstElement);
    }
    expect(emitted).toHaveLength(0);
    await autosave();
    expect(savedTexts()).toEqual([lines.join("\n") + suffix]);

    await act(async () => { setNote(makeNote("short", bodyOf("下一篇"))); });
    await nextFrame();
    await autosave();
    expect(text()).toBe("下一篇");
    expect(emitted).toHaveLength(1);
    expect(emitted[0]._noteId).toBe("long");
  });

  it("DCC-002: 输入法组合超过自动保存延迟后，结束输入仍只保存一次完整正文", async () => {
    await mount(makeNote("ime", bodyOf("")));
    const { view } = editor();
    await act(async () => {
      view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      type("本机输入");
    });
    expect(view.composing).toBe(true);
    await autosave();
    expect(savedTexts()).toEqual([]);
    // Android 键盘关闭时可能只发送 compositionend，不再产生正文变更事务。
    await act(async () => {
      view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });
    expect(view.composing).toBe(false);
    await autosave();
    await autosave();
    expect(savedTexts()).toEqual(["本机输入"]);
    expect(emitted[0]._noteId).toBe("ime");
  });

  it("DCC-002: 安卓键盘停在单词末尾时没有结束事件，停笔几秒后写的字也会保存", async () => {
    await mount(makeNote("ime-idle", bodyOf("")));
    const { view } = editor();
    await act(async () => {
      view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      type("hello");
    });
    await autosave();
    expect(savedTexts()).toEqual([]);
    // 安卓上 ProseMirror 等 5 秒没有新输入，就自己把组合状态清掉。
    (view as unknown as { input: { composing: boolean } }).input.composing = false;
    await autosave();
    expect(savedTexts()).toEqual(["hello"]);
  });

  it("DCC-002: 输入法结束后继续输入时仅提交最新一版", async () => {
    await mount(makeNote("ime-next", bodyOf("")));
    const { view } = editor();
    await act(async () => {
      view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      type("甲");
    });
    await autosave();
    await act(async () => {
      view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      type("乙");
    });
    await autosave();
    await autosave();
    expect(savedTexts()).toEqual(["甲乙"]);
  });

  describe("自己写出过的正文", () => {
    it("发出后、回声到达前输入的字留在屏幕上，并随下一次自动保存写出", async () => {
      await typeThroughAutosave("echo");

      await autosave();
      expect(savedTexts()).toEqual(["甲", "甲乙"]);
      expect(text()).toBe("甲乙");
    });

    it("连续多次发出、回声逐个晚到时都不回退", async () => {
      echoImmediately = false;
      await mount(makeNote("late-echo", bodyOf("")));
      await act(async () => { type("甲"); });
      await typeWhileEchoIsPending("乙");
      await autosave();
      expect(savedTexts()).toEqual(["甲", "甲乙"]);

      // 没有等待中的输入，但第二次保存还没有得到确认。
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

    it("服务端改写过的正文：已有新输入就不采用，停下来之后再采用", async () => {
      await mount(makeNote("normalized", bodyOf("")));
      await act(async () => { type("甲"); });
      await autosave();

      await act(async () => {
        confirmSave(emitted[0], 2, withServerBlockIds(emitted[0].content!));
        type("乙");
      });
      expect(text()).toBe("甲乙");

      await autosave();
      expect(savedTexts()).toEqual(["甲", "甲乙"]);
      await act(async () => { confirmSave(emitted[1], 3, withServerBlockIds(emitted[1].content!)); });
      expect(text()).toBe("甲乙");
      expect(editor().state.doc.firstChild?.attrs.blockId).toBe("blk_server0");
    });

    it("置顶等请求带回更早的正文时，保留还没确认的输入", async () => {
      await typeThroughAutosave("metadata");
      await autosave();

      // 置顶请求在「甲乙」写入前就读到了正文，它的返回晚于本地回显。
      await act(async () => {
        setNote((note) => ({ ...note, isPinned: 1, version: 2, content: emitted[0].content! }));
      });
      expect(text()).toBe("甲乙");

      await act(async () => {
        confirmSave(emitted[1], 3);
        type("丙");
      });
      await autosave();
      expect(savedTexts()).toEqual(["甲", "甲乙", "甲乙丙"]);
    });

    it("列表菜单用请求前的旧笔记写回时，保留已经确认的输入", async () => {
      await mount(makeNote("stale-closure", bodyOf("")));
      await act(async () => { type("甲"); });
      await autosave();
      await act(async () => { confirmSave(emitted[0], 2); });
      const beforeRequest = current;

      await act(async () => { type("乙"); });
      await autosave();
      await act(async () => { confirmSave(emitted[1], 3); });
      await act(async () => { setNote({ ...beforeRequest, isPinned: 1 }); });
      expect(text()).toBe("甲乙");

      await act(async () => { type("丙"); });
      await autosave();
      expect(savedTexts()).toEqual(["甲", "甲乙", "甲乙丙"]);
    });

    it("DCC-004: 只打开富文本笔记或切换只读状态不会自动保存旧正文", async () => {
      const note = makeNote("read-only", bodyOf("旧正文"), 7);
      await mount(note);
      // mount 结束前已创建的计时器使用真实时钟，等待首次自动保存窗口结束。
      vi.useRealTimers();
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, AUTOSAVE_MS + 50)); });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      expect(emitted).toHaveLength(0);
      for (const editable of [false, true]) {
        await act(async () => { root.render(<Host initial={note} editable={editable} />); });
        await autosave();
        expect(emitted).toHaveLength(0);
      }
      await act(async () => { type("新输入"); });
      await autosave();
      expect(savedTexts()).toEqual(["旧正文新输入"]);
    });

    it("安卓手动同步只提交待保存输入，空白笔记重新序列化后仍能接收电脑正文", async () => {
      await mount(makeNote("android-sync", "{}", 7));
      expect(handle!.getSnapshot!()!.content).not.toBe("{}");
      await act(async () => { handle!.flushSave(); });
      expect(emitted).toHaveLength(0);

      await act(async () => { setNote(makeNote("android-sync", bodyOf("第一行", "最后一行"), 12)); });
      await nextFrame();
      expect(text()).toBe("第一行\n最后一行");
      await act(async () => { type("补充"); handle!.flushSave(); });
      await autosave();
      expect(savedTexts()).toEqual(["第一行\n最后一行补充"]);
    });

    it("手动同步取走快照后继续输入，写回快照时不回退", async () => {
      await mount(makeNote("manual-sync", bodyOf("")));
      await act(async () => { type("甲"); });
      const snapshot = handle!.getSnapshot!()!;
      handle!.discardPending!();

      await act(async () => { type("乙"); });
      await act(async () => { setNote((note) => ({ ...note, version: 2, content: snapshot.content })); });
      expect(text()).toBe("甲乙");

      await autosave();
      expect(savedTexts()).toEqual(["甲乙"]);
    });

    it("正文自动保存时标题还在输入，标题不回退，之后仍接受外部标题", async () => {
      await mount(makeNote("title", bodyOf("")));
      await act(async () => { type("甲"); });
      await act(async () => {
        titleInput().value = "新标";
        vi.advanceTimersByTime(AUTOSAVE_MS);
        titleInput().value = "新标题";
      });
      expect(emitted[0].title).toBe("新标");
      expect(current.title).toBe("新标");
      expect(titleInput().value).toBe("新标题");

      await act(async () => { setNote((note) => ({ ...note, title: "AI 标题" })); });
      expect(titleInput().value).toBe("AI 标题");
      // 别处又改回了本机发出过的标题，同样要显示出来。
      await act(async () => { setNote((note) => ({ ...note, title: "新标" })); });
      expect(titleInput().value).toBe("新标");
    });
  });

  describe("来自外部的正文仍然替换编辑器内容", () => {
    /** 外部正文生效后，被替换的输入不得再保存，之后的输入接在新正文上。 */
    async function expectReplacedBy(expected: string) {
      expect(text()).toBe(expected);
      const savesBefore = emitted.length;
      await autosave();
      expect(emitted).toHaveLength(savesBefore);

      await nextFrame();
      await act(async () => { type("续"); });
      await autosave();
      expect(emitted).toHaveLength(savesBefore + 1);
      expect(savedTexts().pop()).toBe(`${expected}续`);
    }

    it("别的设备同步过来的修改", async () => {
      await typeThroughAutosave("remote");
      await act(async () => { setNote((note) => ({ ...note, version: 5, content: bodyOf("另一台设备") })); });
      await expectReplacedBy("另一台设备");
    });

    it("DCC-004: 只是点在一个词上（安卓键盘算作正在输入），别的设备的修改也照样显示，不会被旧正文盖掉", async () => {
      await mount(makeNote("remote-composing", bodyOf("hello")));
      const { view } = editor();
      const compose = (type: string) => act(async () => { view.dom.dispatchEvent(new CompositionEvent(type, { bubbles: true })); });
      await compose("compositionstart");
      expect(view.composing).toBe(true);
      await act(async () => { setNote((note) => ({ ...note, version: 2, content: bodyOf("另一台设备") })); });
      expect(text()).toBe("另一台设备");
      await compose("compositionend");
      await expectReplacedBy("另一台设备");
    });

    it("别的设备改回了本机早先保存过的正文", async () => {
      await typeThroughAutosave("remote-revert");
      await act(async () => { confirmSave(emitted[0], 2); });
      await autosave();
      await act(async () => { confirmSave(emitted[1], 3); });

      await act(async () => { setNote((note) => ({ ...note, version: 4, content: emitted[0].content! })); });
      await expectReplacedBy("甲");
    });

    it("桌面端推送确认把版本号改小后，别的设备改回早先的正文", async () => {
      await typeThroughAutosave("rebase-revert");
      await autosave();
      await act(async () => { confirmSave(emitted[1], 9); });
      await act(async () => { setNote((note) => ({ ...note, version: 5 })); });

      await act(async () => { setNote((note) => ({ ...note, version: 6, content: emitted[0].content! })); });
      await expectReplacedBy("甲");
    });

    it("恢复到本机早先写出过的历史版本", async () => {
      await typeThroughAutosave("restore");
      await act(async () => {
        handle!.discardPending!();
        setNote((note) => ({ ...note, version: 9, content: bodyOf("") }));
      });
      await expectReplacedBy("");
    });

    it("冲突时载入服务端最新版，即使它等于本机早先保存过的正文", async () => {
      await typeThroughAutosave("conflict");
      await autosave();
      await act(async () => {
        handle!.getSnapshot!();
        handle!.discardPending!();
        setNote((note) => ({ ...note, version: 7, content: emitted[0].content! }));
      });
      await expectReplacedBy("甲");
    });

    it("AI 在服务端写入的内容", async () => {
      await typeThroughAutosave("ai");
      await act(async () => { setNote((note) => ({ ...note, version: 3, content: bodyOf("甲", "AI 补充") })); });
      await expectReplacedBy("甲\nAI 补充");
    });

    it("切换到正文相同的另一篇笔记，旧笔记的输入不会写进新笔记", async () => {
      await typeThroughAutosave("note-a");
      await act(async () => { setNote(makeNote("note-b", emitted[0].content!, 3)); });
      await expectReplacedBy("甲");
      expect(emitted[emitted.length - 1]._noteId).toBe("note-b");
    });
  });
});
