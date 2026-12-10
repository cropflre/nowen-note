import { describe, expect, it } from "vitest";
import { EditorSelection, EditorState, type Transaction } from "@codemirror/state";
import { insertNewlineContinueMarkupCommand, markdown, markdownLanguage } from "@codemirror/lang-markdown";

const enter = insertNewlineContinueMarkupCommand({ nonTightLists: false });

function pressEnter(doc: string): string {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [markdown({ base: markdownLanguage })],
  });
  enter({ state, dispatch: (tr: Transaction) => { state = tr.state; } });
  return state.doc.toString();
}

describe("Markdown 列表回车", () => {
  it("第一项后的空项回车退出列表，不插空行变成松散列表", () => {
    expect(pressEnter("- 文件\n- ")).toBe("- 文件\n");
  });

  it("继续列表时保持紧凑", () => {
    expect(pressEnter("- 文件\n- 文件")).toBe("- 文件\n- 文件\n- ");
  });
});
