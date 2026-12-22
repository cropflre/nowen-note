import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import type { Note } from "@/types";
import type { NoteEditorUpdatePayload } from "@/components/editors/types";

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
import { deleteBlock } from "../blockMenuActions";
import { foldedHeadingSection, revealFoldedContent } from "../extensions/HeadingFoldExtension";
import { HEADING_FOLDS_KEY } from "@/lib/headingFoldMemory";
import i18n from "@/i18n";

type Block = { type: string; attrs?: Record<string, unknown>; content?: unknown[] };

const heading = (level: number, text: string, blockId: string | null = `blk_${text}`): Block => ({
  type: "heading",
  attrs: { level, blockId },
  ...(text ? { content: [{ type: "text", text }] } : {}),
});
const paragraph = (text = ""): Block => ({
  type: "paragraph",
  attrs: { blockId: `blk_p_${text || "blank"}` },
  ...(text ? { content: [{ type: "text", text }] } : {}),
});
const body = (...blocks: Block[]) => JSON.stringify({ type: "doc", content: blocks });

const OUTLINE = [
  heading(1, "一章"), paragraph("一章正文"),
  heading(2, "一节"), paragraph("一节正文"),
  heading(3, "小节"), paragraph("小节正文"),
  heading(2, "二节"), paragraph("二节正文"),
  heading(1, "二章"), paragraph("二章正文"),
];
const OUTLINE_TEXTS = ["一章", "一章正文", "一节", "一节正文", "小节", "小节正文", "二节", "二节正文", "二章", "二章正文"];

function makeNote(id: string, content: string, version = 1): Note {
  return {
    id,
    userId: "owner",
    notebookId: "book",
    workspaceId: null,
    title: "标题折叠",
    content,
    contentText: "",
    contentFormat: "tiptap-json",
    version,
    tags: [],
    isTrashed: 0,
  } as unknown as Note;
}

describe("富文本标题折叠", () => {
  let container: HTMLDivElement;
  let root: Root;
  let emitted: NoteEditorUpdatePayload[];
  let setNote: React.Dispatch<React.SetStateAction<Note>>;
  let setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  let navigate: (position: number) => void;

  type HostProps = Partial<React.ComponentProps<typeof TiptapEditor>> & { initial: Note };

  function Host({ initial, ...props }: HostProps) {
    const [note, updateNote] = useState(initial);
    const [searchQuery, updateSearchQuery] = useState("");
    setNote = updateNote;
    setSearchQuery = updateSearchQuery;
    return (
      <TiptapEditor
        note={note}
        searchQuery={searchQuery}
        onUpdate={(data) => { emitted.push(data); }}
        onEditorReady={(scrollTo) => { navigate = scrollTo; }}
        {...props}
      />
    );
  }

  const settle = async () => {
    for (let i = 0; i < 4; i += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  };
  const mount = async (content: string, props: Omit<HostProps, "initial"> = {}, id = "note-a") => {
    await act(async () => { root.render(<Host key={`${id}-${Math.random()}`} initial={makeNote(id, content)} {...props} />); });
    await settle();
  };
  const switchNote = async (id: string, content: string, version = 1) => {
    await act(async () => { setNote(makeNote(id, content, version)); });
    await settle();
  };

  const surface = () => container.querySelector(".tiptap") as HTMLElement & { editor: Editor };
  const editor = () => surface().editor;
  const isShown = (block: Element) => !block.hasAttribute("data-heading-fold-hidden");
  const shown = () => Array.from(surface().children).filter(isShown).map((block) => block.textContent ?? "");
  const blockOf = (text: string) => Array.from(surface().children)
    .find((block) => block.textContent === text) as HTMLElement;
  const arrowOf = (text: string) => blockOf(text).getAttribute("data-heading-fold");
  const posOf = (text: string) => {
    let found = -1;
    editor().state.doc.forEach((node, pos) => { if (found < 0 && node.textContent === text) found = pos; });
    if (found < 0) throw new Error(`正文里没有「${text}」`);
    return found;
  };
  const caretBlock = () => editor().state.selection.$from.parent.textContent;

  /** jsdom 里标题的左边界是 0：负坐标就是标题左侧的箭头，正坐标是标题文字。 */
  const press = async (text: string, clientX: number) => {
    const target = blockOf(text);
    const init = { bubbles: true, cancelable: true, button: 0, clientX, clientY: 0 };
    const down = new MouseEvent("mousedown", init);
    await act(async () => {
      target.dispatchEvent(down);
      target.dispatchEvent(new MouseEvent("mouseup", init));
      target.dispatchEvent(new MouseEvent("click", init));
    });
    return down;
  };
  const clickArrow = (text: string) => press(text, -8);
  /** 折叠并确认真的收起了，免得后面的「展开」断言空过。 */
  const fold = async (text: string) => {
    await clickArrow(text);
    expect(arrowOf(text)).toBe("closed");
  };
  const dispatch = (build: (view: Editor["view"]) => void) => act(async () => { build(editor().view); });
  const select = (from: number, to = from) => dispatch((view) => {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
  });
  /** 等自动保存的 500ms 过去，确认没有保存请求。 */
  const expectNothingSaved = async () => {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    expect(emitted).toEqual([]);
  };

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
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
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => null });
    Element.prototype.scrollTo = (() => {}) as typeof Element.prototype.scrollTo;
    await i18n.changeLanguage("zh-CN");
    emitted = [];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("箭头", () => {
    it.each([1, 2, 3, 4, 5, 6])("%i 级标题下有内容就能折叠", async (level) => {
      await mount(body(heading(level, "标题"), paragraph("正文")));
      expect(arrowOf("标题")).toBe("open");
      await clickArrow("标题");
      expect(arrowOf("标题")).toBe("closed");
      expect(shown()).toEqual(["标题"]);
    });

    it("收起到下一个同级或更高级标题为止，不改正文也不触发保存", async () => {
      await mount(body(...OUTLINE));
      const before = JSON.stringify(editor().getJSON());

      await clickArrow("一节");
      expect(shown()).toEqual(["一章", "一章正文", "一节", "二节", "二节正文", "二章", "二章正文"]);
      await clickArrow("一章");
      expect(shown()).toEqual(["一章", "二章", "二章正文"]);
      // 展开外层时，里面原先收起的那一节保持收起
      await clickArrow("一章");
      expect(shown()).toEqual(["一章", "一章正文", "一节", "二节", "二节正文", "二章", "二章正文"]);
      await clickArrow("一节");
      expect(shown()).toEqual(OUTLINE_TEXTS);

      expect(JSON.stringify(editor().getJSON())).toBe(before);
      await expectNothingSaved();
    });

    it("下面没有内容的标题不显示箭头，写进内容后才出现", async () => {
      await mount(body(heading(1, "空章"), heading(1, "只有空行"), paragraph()));
      expect(arrowOf("空章")).toBeNull();
      expect(arrowOf("只有空行")).toBeNull();

      await dispatch((view) => { view.dispatch(view.state.tr.insertText("新内容", view.state.doc.content.size - 1)); });
      expect(arrowOf("空章")).toBeNull();
      expect(arrowOf("只有空行")).toBe("open");
    });

    it("只有子标题也算有内容", async () => {
      await mount(body(heading(1, "父"), heading(2, "子")));
      expect(arrowOf("父")).toBe("open");
      expect(arrowOf("子")).toBeNull();
      await clickArrow("父");
      expect(shown()).toEqual(["父"]);
    });

    it("笔记末尾没有空行时，折叠不会顺带补空行存一次；之后补上空行也保持折叠", async () => {
      await mount(body(paragraph("开头"), heading(1, "附录"), { type: "horizontalRule" }));
      const before = JSON.stringify(editor().getJSON());
      await clickArrow("附录");
      expect(shown()).toEqual(["开头", "附录"]);
      expect(JSON.stringify(editor().getJSON())).toBe(before);
      await expectNothingSaved();

      await select(1);
      expect(editor().state.doc.lastChild!.type.name).toBe("paragraph");
      expect(shown()).toEqual(["开头", "附录"]);
    });

    it("点标题文字不会折叠，点箭头不抢焦点也不弹键盘", async () => {
      await mount(body(...OUTLINE));
      await press("一章", 12);
      expect(shown()).toEqual(OUTLINE_TEXTS);

      const down = await clickArrow("一章");
      expect(down.defaultPrevented).toBe(true);
      expect(shown()).toEqual(["一章", "二章", "二章正文"]);
    });

    it("鼠标移到箭头上提示折叠或展开，移开就没有", async () => {
      await mount(body(...OUTLINE));
      const hover = (text: string, clientX: number) => act(async () => {
        blockOf(text).dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX }));
      });
      await hover("一章", -8);
      expect(surface().title).toBe("折叠");
      await hover("一章", 12);
      expect(surface().title).toBe("");
      await fold("一章");
      await hover("一章", -8);
      expect(surface().title).toBe("展开");
      await hover("二章正文", -8);
      expect(surface().title).toBe("");
    });

    it("折叠框里的标题不参与，正文标题照常收起整个折叠框", async () => {
      await mount(body(
        heading(1, "外层"),
        { type: "details", content: [
          { type: "detailsSummary", content: [{ type: "text", text: "折叠框" }] },
          { type: "detailsContent", content: [heading(2, "框内标题"), paragraph("框内正文")] },
        ] },
        paragraph("框后正文"),
      ));
      expect(surface().querySelectorAll("[data-heading-fold]")).toHaveLength(1);
      await clickArrow("外层");
      expect(shown()).toEqual(["外层"]);
    });

    it("只读时也能折叠，且不触发保存", async () => {
      await mount(body(...OUTLINE), { editable: false });
      await clickArrow("一章");
      expect(shown()).toEqual(["一章", "二章", "二章正文"]);
      await clickArrow("一章");
      expect(shown()).toEqual(OUTLINE_TEXTS);
      await expectNothingSaved();
    });

    it("分窗编辑器一章只有一部分在同一个编辑器里，不提供折叠", async () => {
      await mount(body(...OUTLINE), { useParentScrollContainer: true });
      expect(surface().querySelector("[data-heading-fold]")).toBeNull();
    });
  });

  describe("编辑时", () => {
    it("在标题里、标题前后打字都保持折叠", async () => {
      await mount(body(paragraph("开头"), ...OUTLINE));
      await fold("一节");
      await dispatch((view) => { view.dispatch(view.state.tr.insertText("更长的", 1)); });
      await dispatch((view) => { view.dispatch(view.state.tr.insertText("第", posOf("一节") + 1)); });
      expect(arrowOf("第一节")).toBe("closed");
      await dispatch((view) => { view.dispatch(view.state.tr.insertText("补充", posOf("二章正文") + 1)); });
      expect(shown()).toEqual(["更长的开头", "一章", "一章正文", "第一节", "二节", "二节正文", "二章", "补充二章正文"]);
    });

    it("光标在要收起的内容里时，移到标题末尾", async () => {
      await mount(body(...OUTLINE));
      await select(posOf("小节正文") + 2);
      await fold("一节");
      expect(shown()).not.toContain("小节正文");
      expect(caretBlock()).toBe("一节");
      expect(editor().state.selection.$from.parentOffset).toBe("一节".length);
    });

    it("光标进入收起的内容时只展开挡住它的那几层", async () => {
      await mount(body(...OUTLINE));
      await fold("小节");
      await fold("一节");
      await fold("二章");
      await select(posOf("一节正文") + 1);
      expect(arrowOf("一节")).toBe("open");
      expect(arrowOf("小节")).toBe("closed");
      expect(arrowOf("二章")).toBe("closed");
      await select(posOf("小节正文") + 1);
      expect(arrowOf("小节")).toBe("open");
      expect(arrowOf("二章")).toBe("closed");
    });

    it("选区从外面整段跨过收起的内容时保持折叠", async () => {
      await mount(body(...OUTLINE));
      await fold("一节");
      await select(posOf("一章正文") + 1, posOf("二节正文") + 2);
      expect(arrowOf("一节")).toBe("closed");
      await dispatch(() => { editor().commands.selectAll(); });
      expect(arrowOf("一节")).toBe("closed");
    });

    it("在折叠的标题末尾回车，展开并在标题下面继续写", async () => {
      await mount(body(...OUTLINE));
      await fold("一节");
      await select(posOf("一节") + 1 + "一节".length);
      await dispatch(() => { editor().commands.splitBlock(); });
      expect(arrowOf("一节")).toBe("open");
      expect(shown()).toContain("小节正文");
      expect(caretBlock()).toBe("");
    });

    it("在标题开头回车时折叠跟着标题走", async () => {
      await mount(body(...OUTLINE));
      await fold("一节");
      await select(posOf("一节") + 1);
      await dispatch(() => { editor().commands.splitBlock(); });
      expect(arrowOf("一节")).toBe("closed");
      expect(shown()).toEqual(["一章", "一章正文", "", "一节", "二节", "二节正文", "二章", "二章正文"]);
    });

    it("在后一个标题开头回车时展开，新空行不会藏进收起的内容里", async () => {
      await mount(body(...OUTLINE));
      await fold("一节");
      await select(posOf("二节") + 1);
      await dispatch(() => { editor().commands.splitBlock(); });
      expect(shown()).toEqual(["一章", "一章正文", "一节", "一节正文", "小节", "小节正文", "", "二节", "二节正文", "二章", "二章正文"]);
    });

    it("删掉后面的标题时展开，原本看得见的正文不会被一起收走", async () => {
      await mount(body(...OUTLINE));
      await fold("一节");
      await dispatch(() => { deleteBlock(editor(), posOf("二节") + 1); });
      expect(shown()).toEqual(OUTLINE_TEXTS.filter((text) => text !== "二节"));
    });

    it("在标题末尾按 Delete 并进收起的内容时展开", async () => {
      await mount(body(...OUTLINE));
      await fold("一节");
      await select(posOf("一节") + 1 + "一节".length);
      await dispatch(() => { editor().commands.joinForward(); });
      expect(shown()).toEqual(["一章", "一章正文", "一节一节正文", "小节", "小节正文", "二节", "二节正文", "二章", "二章正文"]);
    });

    it("内容插进收起的部分时展开", async () => {
      await mount(body(...OUTLINE));
      await fold("二章");
      await dispatch((view) => {
        view.dispatch(view.state.tr.insert(
          view.state.doc.content.size,
          view.state.schema.nodes.paragraph.create(null, view.state.schema.text("末尾追加")),
        ));
      });
      expect(shown()).toContain("末尾追加");
      expect(shown()).toContain("二章正文");
    });

    it("标题改成正文或被删掉后，内容重新显示", async () => {
      await mount(body(...OUTLINE));
      await fold("一节");
      await select(posOf("一节") + 1);
      await dispatch(() => { editor().commands.setParagraph(); });
      expect(shown()).toEqual(OUTLINE_TEXTS);

      await fold("二章");
      await dispatch(() => { deleteBlock(editor(), posOf("二章") + 1); });
      expect(shown()).toEqual(OUTLINE_TEXTS.filter((text) => text !== "二章"));
    });

    it("旧笔记第一次编辑补块编号时保持折叠", async () => {
      await mount(body(heading(1, "旧标题", null), paragraph("旧正文"), heading(1, "下一章", null), paragraph("其他")));
      await fold("旧标题");
      await dispatch((view) => { view.dispatch(view.state.tr.insertText("改", posOf("其他") + 1)); });
      expect(blockOf("旧标题").getAttribute("data-block-id")).toMatch(/^blk_/);
      expect(shown()).toEqual(["旧标题", "下一章", "改其他"]);
    });

    it("整节拖到别处后保持折叠；落点后面多出别的正文时展开", async () => {
      await mount(body(...OUTLINE));
      await fold("一节");
      const move = (target: number) => dispatch((view) => {
        const section = foldedHeadingSection(view.state, posOf("一节"))!;
        const slice = view.state.doc.slice(section.pos, section.to);
        const tr = view.state.tr.delete(section.pos, section.to);
        const at = tr.mapping.map(target);
        tr.insert(at, slice.content);
        tr.setSelection(TextSelection.between(tr.doc.resolve(at), tr.doc.resolve(at + slice.size)));
        view.dispatch(tr.setMeta("uiEvent", "drop"));
      });
      await move(posOf("二章"));
      expect(shown()).toEqual(["一章", "一章正文", "二节", "二节正文", "一节", "二章", "二章正文"]);
      await move(posOf("二节正文"));
      expect(shown()).toEqual(["一章", "一章正文", "二节", "一节", "一节正文", "小节", "小节正文", "二节正文", "二章", "二章正文"]);
    });

    it("选中收起内容里的整块时展开", async () => {
      await mount(body(heading(1, "分隔线前"), { type: "horizontalRule" }, heading(1, "分隔线后"), paragraph("正文")));
      await fold("分隔线前");
      await dispatch((view) => {
        view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, foldedHeadingSection(view.state, 0)!.from)));
      });
      expect(arrowOf("分隔线前")).toBe("open");
    });
  });

  describe("跳转", () => {
    it("从大纲跳到收起的标题时展开", async () => {
      await mount(body(...OUTLINE));
      await fold("一章");
      await dispatch(() => { navigate(posOf("小节")); });
      expect(shown()).toContain("小节");
      expect(caretBlock()).toBe("小节");
    });

    it("搜索命中收起的内容时展开", async () => {
      await mount(body(...OUTLINE));
      await fold("一章");
      await fold("二章");
      await act(async () => { setSearchQuery("小节正文"); });
      await settle();
      expect(shown()).toContain("小节正文");
      expect(arrowOf("二章")).toBe("closed");
    });

    it("按页面元素跳转（块引用、批注、脚注）前先展开", async () => {
      await mount(body(...OUTLINE));
      await fold("一章");
      await dispatch(() => { revealFoldedContent(blockOf("小节正文").firstChild!); });
      expect(shown()).toContain("小节正文");
      expect(emitted).toEqual([]);
    });

    it("目标本来就看得见时不动其他折叠", async () => {
      await mount(body(...OUTLINE));
      await fold("一章");
      await dispatch(() => { revealFoldedContent(blockOf("二章正文")); });
      expect(arrowOf("一章")).toBe("closed");
    });
  });

  describe("换正文与记忆", () => {
    it("同一篇笔记换成同步来的新正文时保持折叠，对方加进这一节的内容也不弹开", async () => {
      await mount(body(...OUTLINE));
      await fold("二章");
      await switchNote("note-a", body(paragraph("对方写的开头"), ...OUTLINE, paragraph("对方写的结尾")), 2);
      expect(shown()).toEqual(["对方写的开头", ...OUTLINE_TEXTS.slice(0, -1)]);
      await expectNothingSaved();
    });

    it("另一篇笔记默认展开，内容完全相同也一样；换回来恢复原来的折叠", async () => {
      await mount(body(...OUTLINE));
      await fold("一节");
      await switchNote("note-b", body(...OUTLINE));
      expect(shown()).toEqual(OUTLINE_TEXTS);
      await fold("二章");
      await switchNote("note-a", body(...OUTLINE));
      expect(shown()).toEqual(["一章", "一章正文", "一节", "二节", "二节正文", "二章", "二章正文"]);
      await expectNothingSaved();
    });

    it("重新打开笔记时恢复折叠，展开过的不再收起", async () => {
      await mount(body(...OUTLINE));
      await fold("一节");
      await fold("二章");
      await clickArrow("二章");
      await mount(body(...OUTLINE));
      expect(shown()).toEqual(["一章", "一章正文", "一节", "二节", "二节正文", "二章", "二章正文"]);
    });

    it("恢复折叠时光标不会留在收起的内容里", async () => {
      await mount(body(...OUTLINE));
      await fold("一章");
      await switchNote("note-b", body(paragraph("另一篇".repeat(8)), paragraph("乙")));
      await select(20);
      await switchNote("note-a", body(...OUTLINE));
      expect(shown()).toEqual(["一章", "二章", "二章正文"]);
      expect(shown()).toContain(caretBlock());
    });

    it("本机存储不可用时照常折叠", async () => {
      const getItem = Storage.prototype.getItem;
      const setItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key: string) {
        if (key === HEADING_FOLDS_KEY) throw new Error("denied");
        return getItem.call(this, key);
      });
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === HEADING_FOLDS_KEY) throw new Error("quota");
        setItem.call(this, key, value);
      });
      await mount(body(...OUTLINE));
      await fold("一章");
      expect(shown()).toEqual(["一章", "二章", "二章正文"]);
    });
  });
});
