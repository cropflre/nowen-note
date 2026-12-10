// @vitest-environment jsdom

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { markdownLivePreviewExtension } from "@/lib/markdownLivePreview";

beforeAll(() => {
  if (!(globalThis as any).ResizeObserver) {
    (globalThis as any).ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

const views: EditorView[] = [];
afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
  document.body.innerHTML = "";
});

function mount(doc: string, anchor = doc.length): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: { anchor },
      extensions: [markdown({ base: markdownLanguage }), markdownLivePreviewExtension],
    }),
  });
  views.push(view);
  return view;
}

function lineText(view: EditorView, index: number): string {
  return view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")[index]?.textContent ?? "";
}

describe("Markdown 实时预览行内渲染", () => {
  it("光标不在的标题、加粗、行内代码隐藏标记，光标所在行或元素露出源码", () => {
    const doc = "## 标题\n\n**加粗** 和 `code`\n\n当前";
    const view = mount(doc);

    expect(view.contentDOM.querySelector(".cm-live-preview-block")).toBeNull();
    expect(view.contentDOM.querySelector(".cm-line.cm-lp-h2")?.textContent).toBe("标题");
    expect(lineText(view, 2)).toBe("加粗 和 code");
    expect(view.contentDOM.querySelector(".cm-lp-code")).not.toBeNull();

    view.dispatch({ selection: { anchor: 1 } });
    expect(view.contentDOM.querySelector(".cm-line.cm-lp-h2")?.textContent).toBe("## 标题");
    // 行内格式按元素露出源码（与 Typora 一致）：光标在加粗里，同行的行内代码仍保持渲染。
    view.dispatch({ selection: { anchor: doc.indexOf("加粗") + 1 } });
    expect(lineText(view, 2)).toBe("**加粗** 和 code");
    view.dispatch({ selection: { anchor: doc.indexOf("code") + 1 } });
    expect(lineText(view, 2)).toBe("加粗 和 `code`");
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("列表在编辑器内保持紧凑行，不再整块替换成预览", () => {
    const doc = "- 文件\n- 文件\n- 文件\n\n当前";
    const view = mount(doc);

    expect(view.contentDOM.querySelector(".cm-live-preview-block")).toBeNull();
    expect(view.contentDOM.querySelectorAll(".cm-lp-bullet")).toHaveLength(3);
    expect(lineText(view, 0)).toBe("• 文件");

    view.dispatch({ selection: { anchor: doc.indexOf("文件") + 1 } });
    expect(lineText(view, 0)).toBe("- 文件");
    expect(view.contentDOM.querySelectorAll(".cm-lp-bullet")).toHaveLength(2);
  });

  it("任务复选框可直接勾选并写回 Markdown", () => {
    const doc = "- [ ] 待办\n\n当前";
    const view = mount(doc);
    const checkbox = view.contentDOM.querySelector<HTMLInputElement>("input.cm-lp-task");
    expect(checkbox?.checked).toBe(false);

    checkbox!.click();
    expect(view.state.doc.toString()).toBe("- [x] 待办\n\n当前");
    expect(view.contentDOM.querySelector<HTMLInputElement>("input.cm-lp-task")?.checked).toBe(true);
  });

  it("链接只显示文字，引用块与分割线按样式显示", () => {
    const doc = "[官网](https://example.com)\n\n> 引用内容\n\n---\n\n当前";
    const view = mount(doc);

    const link = view.contentDOM.querySelector<HTMLElement>(".cm-lp-link");
    expect(link?.textContent).toBe("官网");
    expect(link?.dataset.href).toBe("https://example.com");
    expect(lineText(view, 0)).toBe("官网");
    expect(view.contentDOM.querySelector(".cm-line.cm-lp-quote")?.textContent).toBe("引用内容");
    expect(view.contentDOM.querySelector(".cm-lp-hr")).not.toBeNull();
  });

  it("标题文字和露出源码的标记打上实时预览配色类名（覆盖源码配色与深色主题的标题红色）", () => {
    const doc = "## 标题\n\n当前";
    const view = mount(doc, 1);

    const heading = view.contentDOM.querySelector(".cm-line.cm-lp-h2")!;
    expect(Array.from(heading.querySelectorAll(".cm-lp-heading-text")).map((el) => el.textContent).join("")).toContain("标题");
    expect(heading.querySelector(".cm-lp-mark-text")?.textContent).toBe("##");
  });

  it("表格、公式、图片等复杂块仍整块渲染", () => {
    const doc = "| a | b |\n| - | - |\n| 1 | 2 |\n\n公式 $x$\n\n![图](https://example.com/a.png)\n\n当前";
    const view = mount(doc);
    expect(view.contentDOM.querySelectorAll(".cm-live-preview-block")).toHaveLength(3);
  });
});
