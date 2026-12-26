import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => {
  const real = window.navigator.userAgent;
  const use = (value: string) => Object.defineProperty(window.navigator, "userAgent", { value, configurable: true });
  use("Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36");
  return { real, use };
});

import { Editor, type JSONContent } from "@tiptap/core";
import { getTiptapExtensions } from "@/lib/contentFormat";
import { createKeyboardExtension } from "../tiptap/keyboardExtension";
import { SoftKeyboardExtension } from "../extensions/SoftKeyboardExtension";

const p = (value = ""): JSONContent => ({ type: "paragraph", ...(value ? { content: [{ type: "text", text: value }] } : {}) });

const outline = (target: Editor) => {
  const walk = (node: JSONContent): string => node.text ?? `${node.type}(${(node.content ?? []).map(walk).join(",")})`;
  return (target.getJSON().content ?? []).map(walk).join(" ");
};

/** 安卓键盘和 Chrome：键盘记着正在输入的词，每按一个键都把整个词交给浏览器，换掉上一次的。 */
class Keyboard {
  private word = "";
  /** 浏览器里正在输入的那段文字。页面换掉文字节点后它收拢成空，浏览器就当作没有在输入。 */
  private composing: Range | null = null;

  constructor(private readonly target: Editor) {
    // 这个属性一变，安卓会让键盘重新开始，键盘就不记得刚才的词了。
    new MutationObserver(() => { this.word = ""; }).observe(this.dom, { attributes: true, attributeFilter: ["enterkeyhint"] });
  }

  private get dom() { return this.target.view.dom; }

  private fire(type: string, data: string) {
    this.dom.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }));
  }

  private keydown(keyCode = 229) {
    this.dom.dispatchEvent(Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), { key: keyCode === 13 ? "Enter" : "Unidentified", keyCode }));
  }

  private async write(text: string) {
    const selection = window.getSelection()!;
    this.keydown();
    if (this.composing?.collapsed) this.composing = null;
    if (this.composing) {
      // Chrome 先临时选中正在输入的词。
      selection.removeAllRanges();
      selection.addRange(this.composing.cloneRange());
    } else {
      this.fire("compositionstart", "");
    }
    this.fire("compositionupdate", text);
    this.dom.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertCompositionText", data: text, bubbles: true }));
    const range = this.composing ?? selection.getRangeAt(0).cloneRange();
    let [node, start, end]: [Node, number, number] = [range.startContainer, range.startOffset, range.endOffset];
    if (node.nodeType !== Node.TEXT_NODE) {
      const created = document.createTextNode("");
      (node as Element).replaceChildren(created);
      [node, start, end] = [created, 0, 0];
    }
    // 同样的词再交一次时，Chrome 不动页面，只把光标放回词尾。
    if (node.nodeValue!.slice(start, end) !== text) (node as Text).replaceData(start, end - start, text);
    selection.collapse(node, start + text.length);
    this.composing = document.createRange();
    this.composing.setStart(node, start);
    this.composing.setEnd(node, start + text.length);
    // 页面一改 ProseMirror 就会读到，早于后面的 input 事件。
    await Promise.resolve();
    this.dom.dispatchEvent(new InputEvent("input", { inputType: "insertCompositionText", data: text, bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
  }

  async press(...letters: string[]) {
    for (const letter of letters) {
      // 两次按键之间总有间隔，键盘来得及重新开始。
      await vi.advanceTimersByTimeAsync(50);
      await this.write(this.word += letter);
    }
  }

  /** 点在一个词的末尾：键盘把这个词当作正在输入。 */
  async tapAfter(word: string) {
    const walker = document.createTreeWalker(this.dom, NodeFilter.SHOW_TEXT);
    while (!walker.nextNode()?.nodeValue?.endsWith(word));
    const node = walker.currentNode as Text;
    window.getSelection()!.collapse(node, node.length);
    document.dispatchEvent(new Event("selectionchange"));
    this.word = word;
    this.composing = document.createRange();
    this.composing.setStart(node, node.length - word.length);
    this.composing.setEnd(node, node.length);
    this.fire("compositionstart", "");
    this.fire("compositionupdate", word);
    await vi.advanceTimersByTimeAsync(0);
  }

  /** 按回车时，键盘先把正在输入的词原样再交一次，结束后才是回车。 */
  async enter() {
    if (this.word) {
      await this.write(this.word);
      this.fire("compositionend", this.word);
    }
    this.word = "";
    this.composing = null;
    this.keydown(13);
    this.dom.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(50);
  }
}

let editor: Editor | null = null;

async function open(...content: JSONContent[]) {
  const element = document.body.appendChild(document.createElement("div"));
  const opened = editor = new Editor({
    element,
    extensions: [...getTiptapExtensions(), createKeyboardExtension({ current: () => {} }), SoftKeyboardExtension],
    content: { type: "doc", content },
  });
  opened.commands.setTextSelection(opened.state.doc.content.size - 1);
  opened.view.focus();
  await vi.advanceTimersByTimeAsync(80);
  return { opened, keyboard: new Keyboard(opened) };
}

const pause = () => vi.advanceTimersByTimeAsync(7_000);

describe("安卓软键盘正在输入的词", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // jsdom 不算排版，光标滚进视野时要用到。
    const box = new DOMRect();
    Object.assign(Range.prototype, { getClientRects: () => [box], getBoundingClientRect: () => box });
  });

  afterEach(() => {
    editor?.destroy();
    editor = null;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  afterAll(() => { phone.use(phone.real); });

  it("停笔再打字，前面的词不会重复一遍", async () => {
    const { opened, keyboard } = await open(p());
    await keyboard.press("h", "e");
    await pause();
    await keyboard.press("b");
    expect(outline(opened)).toBe("paragraph(heb)");
  });

  it("点在词尾停一会儿再按回车，那个词还在", async () => {
    const { opened, keyboard } = await open(p("前文 hello"));
    await keyboard.tapAfter("hello");
    await pause();
    await keyboard.enter();
    expect(outline(opened)).toBe("paragraph(前文 hello) paragraph()");
  });

  it("打到一半改成标题或列表，接着打字不会重复", async () => {
    const { opened, keyboard } = await open(p());
    await keyboard.press("h", "e");
    opened.commands.toggleHeading({ level: 2 });
    await keyboard.press("b");
    expect(outline(opened)).toBe("heading(heb) paragraph()");
    opened.commands.toggleHeading({ level: 2 });
    opened.commands.toggleBulletList();
    await keyboard.press("c");
    expect(outline(opened)).toBe("bulletList(listItem(paragraph(hebc))) paragraph()");
  });

  it("停笔后不再算正在输入，自动保存等可以继续，页面上的文字原样不动", async () => {
    const { opened, keyboard } = await open(p());
    await keyboard.press("h", "e");
    const shown = opened.view.dom.querySelector("p")!.firstChild;
    expect(opened.view.composing).toBe(true);
    await pause();
    expect(opened.view.composing).toBe(false);
    expect(opened.view.dom.querySelector("p")!.firstChild).toBe(shown);
  });

  it("一直在打字、或改动的是别的段落时，键盘不重新开始", async () => {
    const { opened, keyboard } = await open(p("上面"), p());
    await keyboard.press("h", "e", "b");
    await pause();
    opened.commands.insertContentAt(1, "别处加的");
    await keyboard.press("c");
    await keyboard.enter();
    expect(outline(opened)).toBe("paragraph(别处加的上面) paragraph(hebc) paragraph()");
    expect(opened.view.dom.hasAttribute("enterkeyhint")).toBe(false);
  });
});
