import { Editor } from "@tiptap/core";
import { Table, TableCell, TableHeader } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TableRowResizable } from "../TableRowResizable";

const ROW_HEIGHT = 40;

describe("行高拖拽手柄", () => {
  let host: HTMLDivElement;
  let editor: Editor;
  let wrapper: DOMRect;

  const handle = () => document.querySelector<HTMLElement>(".tiptap-row-resize-handle");
  const visible = () => !!handle() && handle()!.style.display !== "none";
  /** 与浏览器一致：手柄可见且盖住该点时，命中的是手柄而不是单元格。 */
  const hit = (x: number, y: number): Element | null => {
    if (visible()) {
      const top = parseFloat(handle()!.style.top);
      const left = parseFloat(handle()!.style.left);
      if (y >= top && y < top + 12 && x >= left && x < left + parseFloat(handle()!.style.width)) return handle();
    }
    const row = [...host.querySelectorAll("tr")][Math.floor((y - 100) / ROW_HEIGHT)];
    return row && y >= 100 && x >= wrapper.left && x < wrapper.right ? row.querySelector("td") : document.body;
  };
  const move = async (x: number, y: number) => {
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: x, clientY: y, bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  };

  const heights = () => {
    const values: unknown[] = [];
    editor.state.doc.descendants((node) => { if (node.type.name === "tableRow") values.push(node.attrs.height); });
    return values;
  };
  const mouse = (type: string, y: number) =>
    window.dispatchEvent(new MouseEvent(type, { button: 0, clientX: 150, clientY: y, bubbles: true, cancelable: true }));
  /** 从第二行底边按下，依次经过各个位置，在最后一个位置松开。 */
  const drag = async (...path: number[]) => {
    await move(150, 176);
    mouse("mousedown", 176);
    for (const y of path) mouse("mousemove", y);
    mouse("mouseup", path[path.length - 1] ?? 176);
  };

  beforeEach(() => {
    wrapper = new DOMRect(50, 100, 300, 80);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const row = this.closest("tr");
      if (row) return new DOMRect(50, 100 + row.rowIndex * ROW_HEIGHT, 300, ROW_HEIGHT);
      if (this.classList.contains("tableWrapper")) return wrapper;
      if (this.classList.contains("tiptap-row-resize-handle")) {
        return new DOMRect(parseFloat(this.style.left), parseFloat(this.style.top), parseFloat(this.style.width), 12);
      }
      return new DOMRect(0, 0, 0, 0);
    });
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: hit });
    host = document.createElement("div");
    document.body.appendChild(host);
    editor = new Editor({
      element: host,
      extensions: [StarterKit, Table.configure({ resizable: true }), TableRowResizable, TableCell, TableHeader],
      content: "<table><tr><td>甲</td></tr><tr><td>乙</td></tr></table>",
    });
  });

  afterEach(() => {
    editor.destroy();
    host.remove();
    vi.restoreAllMocks();
  });

  it("指针停在手柄上连续移动时始终可见，离开后隐藏", async () => {
    await move(100, 128);
    expect(visible()).toBe(true);
    const states: boolean[] = [];
    for (let step = 0; step < 6; step += 1) {
      await move(100 + step, 136);
      states.push(visible());
    }
    expect(states).toEqual([true, true, true, true, true, true]);
    await move(100, 110);
    expect(visible()).toBe(false);
    await move(100, 138);
    await move(500, 138);
    expect(visible()).toBe(false);
  });

  it("手柄所属的行被删除后不再保留", async () => {
    await move(100, 136);
    editor.commands.setContent("<p>没有表格</p>");
    await move(101, 136);
    expect(visible()).toBe(false);
  });

  it("横向滚动时裁剪到可视区域，不伸到表外轨道上", async () => {
    wrapper = new DOMRect(120, 100, 150, 80);
    await move(150, 130);
    expect(handle()!.style.left).toBe("120px");
    expect(handle()!.style.width).toBe("150px");
  });

  it("右键不触发拖拽，并让出手柄下方的单元格", async () => {
    await move(100, 136);
    const event = new MouseEvent("mousedown", { button: 2, clientX: 100, clientY: 136, bubbles: true, cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(visible()).toBe(false);
  });

  it("行首滚出可视区后仍能拖动行高", async () => {
    // 坐标定位在被滚出的区域会失败，行位置只能从 DOM 推出。
    vi.spyOn(editor.view, "posAtCoords").mockReturnValue(null);
    wrapper = new DOMRect(120, 100, 150, 80);
    await drag(206);
    expect(heights()).toEqual([null, ROW_HEIGHT + 30]);
  });

  it("一次拖动可以撤销和重做，不影响之前的输入", async () => {
    editor.commands.insertContentAt(3, "新");
    const typed = editor.getText();
    await drag(186, 196, 206);
    expect(heights()).toEqual([null, ROW_HEIGHT + 30]);
    editor.commands.undo();
    expect(heights()).toEqual([null, null]);
    expect(editor.getText()).toBe(typed);
    editor.commands.redo();
    expect(heights()).toEqual([null, ROW_HEIGHT + 30]);

    await drag(196);
    expect(heights()).toEqual([null, ROW_HEIGHT + 20]);
    editor.commands.undo();
    expect(heights()).toEqual([null, ROW_HEIGHT + 30]);
  });

  it("没有拖动或拖回原处时不改行高，也不留下撤销记录", async () => {
    await drag();
    await drag(206, 176);
    expect(heights()).toEqual([null, null]);
    expect(editor.can().undo()).toBe(false);
  });
});
