import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type StateCommand } from "@codemirror/state";
import { insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown";

const continueMarkup = insertNewlineContinueMarkupCommand({ nonTightLists: false });
// 只有标记（可带任务框）的顶层列表项，允许在引用里（如 "> - "）。
const EMPTY_ITEM_RE = /^((?:> ?)*)(?:[-+*]|\d+[.)])(?:[ \t]+\[[ xX]\])?[ \t]*$/;

/**
 * Markdown 编辑器的回车：列表 / 引用续写沿用 CodeMirror，空列表项回车直接退出列表。
 *
 * CodeMirror 退出列表时只删掉标记，光标停在紧挨列表的下一行，接着输入的文字会被当成上一项的
 * 续行（lazy continuation），渲染时并进列表。这里在列表和光标之间留一个空行，和 Typora 一致。
 */
export const insertMarkdownNewline: StateCommand = ({ state, dispatch }) => {
  const range = state.selection.main;
  if (state.readOnly || state.selection.ranges.length > 1 || !range.empty) return continueMarkup({ state, dispatch });

  const line = state.doc.lineAt(range.head);
  const match = EMPTY_ITEM_RE.exec(line.text);
  const previous = line.number > 1 ? state.doc.line(line.number - 1).text : "";
  if (!match || range.head !== line.to || /^[\s>]*$/.test(previous)) return continueMarkup({ state, dispatch });

  // 用语法树确认是列表的最后一项：同样的文字也可能是 Setext 标题下划线；中间的空项交给 CodeMirror 处理。
  const mark = syntaxTree(state).resolveInner(line.from + match[1].length, 1);
  const item = mark.name === "ListMark" ? mark.parent : null;
  if (item?.name !== "ListItem" || item.nextSibling?.name === "ListItem") return continueMarkup({ state, dispatch });

  const quote = match[1];
  const insert = quote.trimEnd() + state.lineBreak + quote;
  dispatch(state.update({
    changes: { from: line.from, to: line.to, insert },
    selection: EditorSelection.cursor(line.from + insert.length),
    scrollIntoView: true,
    userEvent: "input",
  }));
  return true;
};
