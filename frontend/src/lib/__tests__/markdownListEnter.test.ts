import { describe, expect, it } from "vitest";
import { EditorSelection, EditorState, type StateCommand, type Transaction } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { insertNewlineContinueMarkupCommand, markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { insertMarkdownNewline } from "@/lib/markdownListEnter";

function createState(doc: string, cursor = doc.length): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [markdown({ base: markdownLanguage })],
  });
}

function run(command: StateCommand, doc: string, cursor = doc.length): EditorState {
  let state = createState(doc, cursor);
  command({ state, dispatch: (tr: Transaction) => { state = tr.state; } });
  return state;
}

function pressEnter(doc: string, cursor = doc.length): string {
  return run(insertMarkdownNewline, doc, cursor).doc.toString();
}

/** 回车后接着输入文字，返回这段文字是否被解析进列表项。 */
function typedTextIsInList(doc: string, text: string): boolean {
  const entered = run(insertMarkdownNewline, doc);
  const at = entered.selection.main.head;
  const state = entered.update({ changes: { from: at, insert: text } }).state;
  const tree = ensureSyntaxTree(state, state.doc.length)!;
  for (let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(at + 1, 1); node; node = node.parent) {
    if (node.name === "ListItem") return true;
  }
  return false;
}

const codeMirrorEnter = insertNewlineContinueMarkupCommand({ nonTightLists: false });

describe("Markdown 列表回车", () => {
  it("空项回车退出列表，接着输入的文字不并进上一项", () => {
    expect(pressEnter("- 文件\n- ")).toBe("- 文件\n\n");
    expect(typedTextIsInList("- 文件\n- ", "退出后的段落")).toBe(false);
  });

  it("有序列表、任务列表和引用里的列表同样退出", () => {
    expect(pressEnter("1. 第一\n2. ")).toBe("1. 第一\n\n");
    expect(pressEnter("- [ ] 任务\n- [ ] ")).toBe("- [ ] 任务\n\n");
    expect(pressEnter("> - 文件\n> - ")).toBe("> - 文件\n>\n> ");
    expect(typedTextIsInList("> - 文件\n> - ", "引用里的段落")).toBe(false);
  });

  it("继续列表时保持紧凑", () => {
    expect(pressEnter("- 文件\n- 文件")).toBe("- 文件\n- 文件\n- ");
  });

  it("嵌套空项、列表中间的空项和 Setext 标题仍按 CodeMirror 处理", () => {
    const nested = "- 文件\n  - ";
    expect(pressEnter(nested)).toBe("- 文件\n- ");

    const middle = "- 一\n- \n- 二";
    const middleCursor = "- 一\n- ".length;
    expect(pressEnter(middle, middleCursor)).toBe(run(codeMirrorEnter, middle, middleCursor).doc.toString());

    const setext = "标题\n- ";
    expect(pressEnter(setext)).toBe(run(codeMirrorEnter, setext).doc.toString());
  });
});
