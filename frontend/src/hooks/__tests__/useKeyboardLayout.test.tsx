import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeyboardLayout } from "../useCapacitor";

const events = vi.hoisted(() => new Map<string, (event: { keyboardHeight: number }) => void>());
vi.mock("@capacitor/core", async importOriginal => ({
  ...await importOriginal<typeof import("@capacitor/core")>(),
  Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" },
}));
vi.mock("@capacitor/keyboard", () => ({
  Keyboard: { addListener: async (name: string, handler: (event: { keyboardHeight: number }) => void) => {
    events.set(name, handler);
    return { remove: () => events.delete(name) };
  } },
}));

function Editor() {
  useKeyboardLayout();
  return (
    <div data-note-reading-scroll="richtext">
      <div className="ProseMirror" contentEditable suppressContentEditableWarning tabIndex={0}>长文</div>
    </div>
  );
}

describe("移动端正文键盘避让", () => {
  let root: Root;
  let host: HTMLElement;
  let body: HTMLElement;
  let resizeBody: (() => void) | undefined;
  const disconnect = vi.fn();
  const html = document.documentElement;
  const inset = () => html.style.getPropertyValue("--editor-keyboard-inset");
  const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  const show = () => events.get("keyboardWillShow")!({ keyboardHeight: 297 });
  const hide = () => events.get("keyboardWillHide")!({ keyboardHeight: 0 });
  function resize(height: number) {
    vi.stubGlobal("innerHeight", height);
    window.dispatchEvent(new Event("resize"));
  }

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("innerHeight", 905);
    resizeBody = undefined;
    disconnect.mockClear();
    vi.stubGlobal("ResizeObserver", class {
      constructor(private notify: () => void) {}
      observe() { resizeBody = this.notify; }
      disconnect = disconnect;
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<Editor />));
    body = host.querySelector<HTMLElement>(".ProseMirror")!;
    body.scrollIntoView = vi.fn();
    body.focus();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    html.style.removeProperty("--keyboard-height");
    html.style.removeProperty("--editor-keyboard-inset");
    delete html.dataset.keyboard;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("先缩小窗口时不再扣减键盘高度，仍向其他浮层报告原始高度", async () => {
    resize(608);
    show();
    await frame();
    expect(inset()).toBe("0px");
    expect(html.style.getPropertyValue("--keyboard-height")).toBe("297px");
    expect(html.dataset.keyboard).toBe("open");
    expect(body.scrollIntoView).not.toHaveBeenCalled();
  });

  it("先收到键盘通知时适应完全覆盖、部分缩小及已缩小的窗口，收起后清除避让", async () => {
    show();
    await frame();
    expect(inset()).toBe("297px");
    resize(805);
    await frame();
    expect(inset()).toBe("197px");
    resize(608);
    await frame();
    expect(inset()).toBe("0px");
    hide();
    resize(905);
    await frame();
    expect(html.dataset.keyboard).toBeUndefined();
    expect(inset()).toBe("0px");
  });

  it("键盘开着时转屏：按窗口实际缩小的高度算，不再用转屏前的键盘高度多留一块空白", async () => {
    show();
    resize(608);
    vi.stubGlobal("innerWidth", 815);
    resize(384);
    resize(161);
    await frame();
    expect(inset()).toBe("0px");
    expect(html.style.getPropertyValue("--keyboard-height")).toBe("223px");
    expect(html.dataset.keyboard).toBe("open");
    // 之后系统重新报告高度时以它为准。
    show();
    await frame();
    expect(html.style.getPropertyValue("--keyboard-height")).toBe("297px");
  });

  it("仅滚动正文让末行光标露出，不滚动页面或重置已可见光标", async () => {
    const scroll = body.parentElement!;
    scroll.getBoundingClientRect = () => new DOMRect(0, 80, 400, 520);
    const range = document.createRange();
    range.setStart(body.firstChild!, 1);
    range.collapse(true);
    range.getBoundingClientRect = () => new DOMRect(0, 615, 0, 20);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    show();
    await frame();
    expect(scroll.scrollTop).toBeGreaterThanOrEqual(35);
    const previous = scroll.scrollTop;
    range.getBoundingClientRect = () => new DOMRect(0, 480, 0, 20);
    show();
    await frame();
    expect(scroll.scrollTop).toBe(previous);
    expect(body.scrollIntoView).not.toHaveBeenCalled();
  });

  it("Markdown 展开格式栏时重新露出末行，收起键盘后停止跟踪", async () => {
    const scroll = body.parentElement!;
    scroll.removeAttribute("data-note-reading-scroll");
    scroll.className = "cm-scroller";
    body.className = "cm-content";
    scroll.getBoundingClientRect = () => new DOMRect(0, 93, 411, 515);
    let bottom = 600;
    const range = document.createRange();
    range.setStart(body.firstChild!, 1);
    range.collapse(true);
    range.getBoundingClientRect = () => new DOMRect(0, bottom - 16, 0, 16);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    show();
    await frame();
    bottom = 731;
    scroll.getBoundingClientRect = () => new DOMRect(0, 221, 411, 387);
    resizeBody?.();
    await frame();
    expect(scroll.scrollTop).toBeGreaterThanOrEqual(123);
    hide();
    expect(disconnect).toHaveBeenCalled();
    const previous = scroll.scrollTop;
    resizeBody?.();
    await frame();
    expect(scroll.scrollTop).toBe(previous);
  });
});
