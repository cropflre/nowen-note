import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => {
  const real = window.navigator.userAgent;
  const android = "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36";
  const use = (value: string) => Object.defineProperty(window.navigator, "userAgent", { value, configurable: true });
  use(android);
  return { real, android, use };
});

import { Editor, Extension, type Extensions, type JSONContent } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { getTiptapExtensions } from "@/lib/contentFormat";
import { createKeyboardExtension } from "../tiptap/keyboardExtension";
import { SoftKeyboardExtension } from "../extensions/SoftKeyboardExtension";

const text = (value: string): JSONContent => ({ type: "text", text: value });
const p = (value = ""): JSONContent => ({ type: "paragraph", ...(value ? { content: [text(value)] } : {}) });
const h = (value: string): JSONContent => ({ type: "heading", attrs: { level: 2 }, content: [text(value)] });
const list = (...items: JSONContent[]): JSONContent => ({ type: "bulletList", content: items.map((item) => ({ type: "listItem", content: [item] })) });
const box = (...content: JSONContent[]): JSONContent => ({ type: "callout", attrs: { type: "gray", float: "right", width: 40 }, content });
const cell = (value: string): JSONContent => ({ type: "tableCell", content: [p(value)] });
const table: JSONContent = { type: "table", content: [{ type: "tableRow", content: [cell("甲"), cell("")] }] };

/** Chrome 合并段落时，会把段落原来的样式写进一个 span。 */
const CHROME_STYLE = "color: var(--pm-text); font-family: var(--editor-font-family); font-size: var(--editor-font-size, inherit);";

let editor: Editor | null = null;

const settled = () => new Promise((resolve) => setTimeout(resolve, 80));

async function open(...content: JSONContent[]) {
  return openWith([], ...content);
}

async function openWith(extra: Extensions, ...content: JSONContent[]) {
  const element = document.body.appendChild(document.createElement("div"));
  editor = new Editor({
    element,
    extensions: [...getTiptapExtensions(), createKeyboardExtension({ current: () => {} }), SoftKeyboardExtension, ...extra],
    content: { type: "doc", content },
  });
  const opened = editor;
  opened.view.focus();
  // ProseMirror 聚焦后 20 毫秒还会放一次光标。
  await settled();
  return opened;
}

/** 选中从“哪段文字的第几个字”到“哪段文字的第几个字”；数字表示第几个空段。 */
function select(target: Editor, from: string | number, offset = 0, to: string | number = from, end = offset) {
  const find = (wanted: string | number, at: number) => {
    let found = -1;
    let empty = 0;
    target.state.doc.descendants((node, pos) => {
      if (found >= 0) return;
      if (typeof wanted === "number") {
        if (node.isTextblock && !node.content.size && empty++ === wanted) found = pos + 1;
      } else if (node.isText && node.text === wanted) found = pos + at;
    });
    return found;
  };
  target.view.dispatch(target.state.tr.setSelection(TextSelection.create(target.state.doc, find(from, offset), find(to, end))));
}

const outline = (target: Editor) => {
  const walk = (node: JSONContent): string => node.text !== undefined
    ? `${node.text}${node.marks?.length ? `〈${node.marks.map((mark) => mark.type).join()}〉` : ""}`
    : `${node.type}(${(node.content ?? []).map(walk).join(",")})`;
  return (target.getJSON().content ?? []).map(walk).join(" ");
};
const caret = (target: Editor) => {
  const { selection } = target.state;
  return `${selection.from}-${selection.to}`;
};

/** 页面上的光标在正文里的位置。 */
const pageCaret = (target: Editor) => {
  const selection = window.getSelection();
  return selection?.focusNode ? target.view.posAtDOM(selection.focusNode, selection.focusOffset) : null;
};

/** 真正的按键，作为应有的结果。 */
function realKey(target: Editor, key: "Backspace" | "Enter") {
  const event = Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), { key, code: key, keyCode: key === "Enter" ? 13 : 8 });
  target.view.someProp("handleKeyDown", (handle) => handle(target.view, event as unknown as KeyboardEvent));
}

interface Input {
  type: string;
  /** 浏览器准备删除的范围（文档位置）。 */
  range?: [number, number];
  /** 范围里看得见的文字；不写就是全部。 */
  shown?: string;
  /** 浏览器自己对页面做的改动。 */
  browser?: () => void;
  data?: string;
}

/** 软键盘的一次输入：先是 229 按键，再是 beforeinput；退格取消不掉，回车可以。 */
async function type(target: Editor, { type: inputType, range, shown, browser, data }: Input) {
  const { view } = target;
  view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Unidentified", keyCode: 229, bubbles: true, cancelable: true } as KeyboardEventInit));
  const event = new InputEvent("beforeinput", { inputType, data, bubbles: true, cancelable: true });
  if (range) {
    const start = view.domAtPos(range[0]);
    const end = view.domAtPos(range[1]);
    Object.defineProperty(event, "getTargetRanges", { value: () => [{ startContainer: start.node, startOffset: start.offset, endContainer: end.node, endOffset: end.offset }] });
    // 这时 Chrome 已经选中要删的范围；取出的文字只有看得见的部分，跨段落时带换行。
    vi.spyOn(Selection.prototype, "toString").mockReturnValue(shown ?? target.state.doc.textBetween(range[0], range[1], "\n"));
  }
  view.dom.dispatchEvent(event);
  if (inputType !== "insertParagraph" || !event.defaultPrevented) browser?.();
  // 页面一改，ProseMirror 马上就会读到，早于后面的 input 事件。
  await Promise.resolve();
  view.dom.dispatchEvent(new InputEvent("input", { inputType, bubbles: true }));
  if (range && event.defaultPrevented) {
    // 软键盘删除之后，Chrome 还会按字数再放一次光标，不管页面已经恢复原样。
    const { node, offset } = view.domAtPos(range[0]);
    window.getSelection()?.collapse(node, offset);
  }
  return event;
}

/** Chrome 把后一块的内容搬到前一块末尾，去掉后一块。 */
function joinLikeChrome(first: Element, second: Element) {
  const span = document.createElement("span");
  span.setAttribute("style", CHROME_STYLE);
  span.append(...Array.from(second.childNodes));
  first.append(span);
  second.remove();
}

/** 同样的内容和光标，分别用软键盘和真正的退格键，结果应当相同。 */
async function backspaceLikeRealKey(content: JSONContent[], at: string | number, join: (dom: HTMLElement) => [Element, Element]) {
  const real = await open(...content);
  select(real, at);
  realKey(real, "Backspace");
  const expected = [outline(real), caret(real)];
  real.destroy();
  const soft = await open(...content);
  select(soft, at);
  const [first, second] = join(soft.view.dom);
  const { from } = soft.state.selection;
  const end = soft.view.posAtDOM(first, first.childNodes.length);
  await type(soft, { type: "deleteContentBackward", range: [end, from], browser: () => joinLikeChrome(first, second) });
  await settled();
  expect([outline(soft), caret(soft)]).toEqual(expected);
  if (soft.state.selection.empty) expect(pageCaret(soft)).toBe(soft.state.selection.from);
  // 页面和正文一致，没有留下浏览器搬动过的内容。
  expect(soft.view.dom.innerHTML).not.toContain("--pm-text");
  expect(soft.view.dom.textContent?.replace(/\u200b/g, "")).toBe(soft.state.doc.textContent);
  return expected[0];
}

beforeEach(() => {
  // jsdom 不排版，没有这两个接口；滚动到光标时要用。
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

afterEach(() => {
  vi.restoreAllMocks();
  editor?.destroy();
  editor = null;
  document.body.innerHTML = "";
  phone.use(phone.android);
});

describe("安卓软键盘的退格和回车", () => {
  it("在段首退格：并到上一段，不把浏览器写的样式存进正文", async () => {
    expect(await backspaceLikeRealKey([p("上面"), p("下面")], "下面", (dom) => [dom.children[0], dom.children[1]])).toBe("paragraph(上面下面)");
  });

  it("在标题、列表项和引用开头退格，与实体键一样只去掉格式", async () => {
    expect(await backspaceLikeRealKey([p("上面"), h("标题")], "标题", (dom) => [dom.children[0], dom.children[1]])).toContain("paragraph(上面) paragraph(标题)");
    editor?.destroy();
    await backspaceLikeRealKey([list(p("一"), p("二"))], "二", (dom) => {
      const items = dom.querySelectorAll("li p");
      return [items[0], items[1]];
    });
    editor?.destroy();
    expect(await backspaceLikeRealKey([p("上面"), { type: "blockquote", content: [p("引用")] }], "引用", (dom) => [dom.children[0], dom.querySelector("blockquote p")!])).toContain("paragraph(上面) paragraph(引用)");
  });

  it("在表格后面的段首退格，不会把内容塞进单元格", async () => {
    const result = await backspaceLikeRealKey([table, p("下面")], "下面", (dom) => {
      const cells = dom.querySelectorAll("td p");
      return [cells[cells.length - 1], dom.lastElementChild!];
    });
    expect(result).toBe("table(tableRow(tableCell(paragraph(甲)),tableCell(paragraph()))) paragraph(下面)");
  });

  it("空文本框可以用退格去掉", async () => {
    const result = await backspaceLikeRealKey([p("上面"), box(p()), p("下面")], 0, (dom) => [dom.children[0], dom.children[1].querySelector("p")!]);
    expect(result).not.toContain("callout");
  });

  it("只在一段文字里删字时仍由浏览器处理", async () => {
    const target = await open(p("上面"), p("下面几个字"));
    select(target, "下面几个字", 5);
    const at = target.state.selection.from;
    const event = await type(target, {
      type: "deleteContentBackward",
      range: [at - 1, at],
      browser: () => { (target.view.dom.children[1].firstChild as Text).data = "下面几个"; },
    });
    expect(event.defaultPrevented).toBe(false);
    await settled();
    expect(outline(target)).toBe("paragraph(上面) paragraph(下面几个)");
  });

  it("在单元格开头退格什么都不做，光标留在原处", async () => {
    await backspaceLikeRealKey([p("上面"), { type: "table", content: [{ type: "tableRow", content: [cell("甲"), cell("乙")] }] }, p("下面")], "乙", (dom) => {
      const cells = dom.querySelectorAll("td p");
      return [cells[0], cells[1]];
    });
  });

  it("一次退格只触发一次按键处理", async () => {
    let times = 0;
    const counter = Extension.create({ name: "counter", priority: 900, addKeyboardShortcuts: () => ({ Backspace: () => { times += 1; return false; } }) });
    const target = await openWith([counter], p("上面"), p());
    select(target, 0);
    const [first, second] = Array.from(target.view.dom.children);
    await type(target, {
      type: "deleteContentBackward",
      range: [3, 5],
      browser: () => { second.remove(); window.getSelection()?.collapse(first.firstChild, 2); },
    });
    await settled();
    expect(outline(target)).toBe("paragraph(上面)");
    expect(times).toBe(1);
  });

  it("浏览器把光标放进勾选框、或弄丢光标后重新聚焦，键盘才不会收起", async () => {
    const task = (value: string): JSONContent => ({ type: "taskItem", attrs: { checked: false }, content: [p(value)] });
    const events: string[] = [];
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    const press = async (content: JSONContent[], placeCaret: (target: Editor) => void, corrected = true) => {
      const target = await open(...content);
      select(target, 0);
      events.length = 0;
      for (const name of ["blur", "focus"]) target.view.dom.addEventListener(name, () => events.push(name));
      const { from } = target.state.selection;
      await type(target, { type: "deleteContentBackward", range: [from - 1, from], shown: "" });
      placeCaret(target);
      if (corrected) {
        document.dispatchEvent(new Event("selectionchange"));
        // 光标的错误位置只出现一会儿：ProseMirror 处理完 selectionchange 就会改回来。
        target.view.focus();
      }
      await settled();
      const result = [outline(target), pageCaret(target) === target.state.selection.from, events.join()];
      target.destroy();
      return result;
    };
    const inCheckbox = await press([{ type: "taskList", content: [task("一"), task("")] }, p("下")], (target) => {
      const label = target.view.dom.querySelectorAll("label")[1];
      label.setAttribute("contenteditable", "false");
      window.getSelection()?.collapse(label, 0);
    });
    expect(inCheckbox).toEqual(["taskList(taskItem(paragraph(一))) paragraph() paragraph(下)", true, "blur,focus"]);
    for (const corrected of [true, false]) {
      expect(await press([p("上"), p(), p("下")], () => window.getSelection()?.removeAllRanges(), corrected)).toEqual(["paragraph(上) paragraph(下)", true, "blur,focus"]);
    }
    // 平常的退格不必失焦。
    expect(await press([p("上"), p(), p("下")], (target) => window.getSelection()?.collapse(target.view.dom.children[0].firstChild, 1))).toEqual(["paragraph(上) paragraph(下)", true, ""]);
    const watched = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.filter(([name]) => name === "selectionchange").length;
    expect(watched(added)).toBe(4);
    expect(watched(removed)).toBe(4);
  });

  it("删完一段最后一个字紧接着再退格，两次都算数", async () => {
    const target = await open(p("上面"), h("字"), p("下面"));
    select(target, "字", 1);
    const at = target.state.selection.from;
    const second = target.view.dom.children[1];
    await type(target, {
      type: "deleteContentBackward",
      range: [at - 1, at],
      browser: () => { second.replaceChildren(document.createElement("br")); window.getSelection()?.collapse(second, 0); },
    });
    // 单纯删字时 ProseMirror 要过 20 毫秒才读，第二次已经来了。
    await type(target, {
      type: "deleteContentBackward",
      range: [3, 5],
      browser: () => joinLikeChrome(target.view.dom.children[0], second),
    });
    await settled();
    // 第一次删掉字，第二次把空标题变回正文，和实体键一样。
    expect(outline(target)).toBe("paragraph(上面) paragraph() paragraph(下面)");
    expect(caret(target)).toBe("5-5");
  });

  it("键盘一次删掉几个字并跨过段落时，删掉的就是那几个字", async () => {
    const target = await open(p("上面几个字"), p("下面"));
    select(target, "下面");
    const { from } = target.state.selection;
    await type(target, {
      type: "deleteContentBackward",
      range: [4, from],
      browser: () => {
        (target.view.dom.children[0].firstChild as Text).data = "上面几";
        joinLikeChrome(target.view.dom.children[0], target.view.dom.children[1]);
      },
    });
    await settled();
    expect(outline(target)).toBe("paragraph(上面几下面)");
    expect(caret(target)).toBe("4-4");
  });

  it("在收起的折叠块后面退格，不会删掉看不见的内容", async () => {
    const details = (...content: JSONContent[]): JSONContent => ({
      type: "details",
      content: [{ type: "detailsSummary", content: [text("摘要")] }, { type: "detailsContent", content }],
    });
    const content = [details(p("里面的内容")), p("下面")];
    const real = await open(...content);
    select(real, "下面");
    realKey(real, "Backspace");
    const expected = outline(real);
    expect(expected).toContain("里面的内容");
    real.destroy();
    for (const [from, shown] of [[4, "\n"], [3, "要\n"]] as const) {
      const soft = await open(...content);
      select(soft, "下面");
      await type(soft, { type: "deleteContentBackward", range: [from, soft.state.selection.from], shown });
      await settled();
      expect(outline(soft)).toBe(expected);
      soft.destroy();
    }
  });

  it("选中跨段落的内容后删除或打字，剩下的文字不带多余样式", async () => {
    const cut = (target: Editor) => () => {
      const [first, second] = Array.from(target.view.dom.children);
      (first.firstChild as Text).data = "甲";
      (second.firstChild as Text).data = "己";
      joinLikeChrome(first, second);
    };
    const removed = await open(p("甲乙丙"), h("丁戊己"), p("后"));
    select(removed, "甲乙丙", 1, "丁戊己", 2);
    await type(removed, { type: "deleteContentBackward", range: [removed.state.selection.from, removed.state.selection.to], browser: cut(removed) });
    await settled();
    expect(outline(removed)).toBe("paragraph(甲己) paragraph(后)");
    removed.destroy();

    const typed = await open(p("甲乙丙"), p("丁戊己"));
    select(typed, "甲乙丙", 1, "丁戊己", 2);
    await type(typed, {
      type: "insertText",
      data: "新",
      browser: () => { (typed.view.dom.children[0].firstChild as Text).data = typed.view.dom.children.length === 1 ? "甲新己" : "乱"; },
    });
    await settled();
    expect(outline(typed)).toBe("paragraph(甲新己)");
  });

  it("等待处理时编辑器补了块编号，退格照样生效", async () => {
    const target = await open(p("上面"), p("下面"));
    select(target, "下面");
    await type(target, { type: "deleteContentBackward", range: [3, 5] });
    const { tr, doc } = target.state;
    target.view.dispatch(tr.setNodeMarkup(0, undefined, { ...doc.child(0).attrs, blockId: "一" }).setNodeMarkup(4, undefined, { ...doc.child(1).attrs, blockId: "二" }));
    expect(target.state.doc.child(1).attrs.blockId).toBe("二");
    await settled();
    expect(outline(target)).toBe("paragraph(上面下面)");
    expect(caret(target)).toBe("3-3");
  });

  it("组词刚结束就按回车，当场换行", async () => {
    const target = await open(p("上面下面"));
    select(target, "上面下面", 2);
    const event = await type(target, { type: "insertParagraph" });
    expect(event.defaultPrevented).toBe(true);
    expect(outline(target)).toBe("paragraph(上面) paragraph(下面)");
    expect(caret(target)).toBe("5-5");
  });

  it("等待处理时收到别处的正文，以收到的为准", async () => {
    const target = await open(p("上面"), p("下面"));
    select(target, "下面");
    await type(target, { type: "deleteContentBackward", range: [3, 5] });
    target.commands.setContent({ type: "doc", content: [p("上头"), p("另一台设备改过的内容")] }, { emitUpdate: false });
    select(target, "另一台设备改过的内容");
    await settled();
    expect(outline(target)).toBe("paragraph(上头) paragraph(另一台设备改过的内容)");
    expect(caret(target)).toBe("5-5");
  });

  it("电脑上不介入", async () => {
    phone.use(phone.real);
    const target = await open(p("上面"), p("下面"));
    select(target, "下面");
    expect((await type(target, { type: "deleteContentBackward", range: [3, 5] })).defaultPrevented).toBe(false);
  });
});
