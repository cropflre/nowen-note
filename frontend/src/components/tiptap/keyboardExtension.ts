import React from "react";
import { Editor, Extension } from "@tiptap/react";
import { TextSelection, NodeSelection } from "@tiptap/pm/state";
import { canSplit } from "@tiptap/pm/transform";
import { backspaceTabSpaces, handleFirstLineTab, insertTabSpaces, removeTabSpaces } from "@/lib/richTextTabSpaces";
import { insertCodeBlockNewline, normalizeAdjacentLists } from "@/lib/tiptapEditorCommands";

export function handleEnterOnSelectedImage(editor: Editor, shift: boolean): boolean {
  const { state, view } = editor;
  const { selection, schema } = state;
  if (!(selection instanceof NodeSelection)) return false;
  if (selection.node.type.name !== "image") return false;

  const inListItem = editor.isActive("bulletList")
    || editor.isActive("orderedList")
    || editor.isActive("listItem")
    || editor.isActive("taskList")
    || editor.isActive("taskItem");

  // 普通段落内选中图片按 Enter：在图片后拆出独立新段落，避免多张内联图片与 <br>
  // 挤在同一 <p> 内导致光标紧贴下一个 contenteditable="false" 图片并在 Windows Chromium
  // 下触发 selectionBeforeUneditable 干扰中文 IME 组合输入。
  if (!shift && !inListItem && selection.$to.parent.type.name === "paragraph" && canSplit(state.doc, selection.to)) {
    const tr = state.tr.split(selection.to);
    const nextPos = Math.min(tr.doc.content.size, selection.to + 2);
    tr.setSelection(TextSelection.near(tr.doc.resolve(nextPos)));
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  // Shift-Enter 或列表项内图片：插入 hardBreak（不拆断有序列表序号）
  const hardBreak = schema.nodes.hardBreak;
  if (!hardBreak) return false;

  const tr = state.tr.insert(selection.to, hardBreak.create());
  tr.setSelection(TextSelection.create(tr.doc, selection.to + 1));
  view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * 键盘扩展：
 *   - Tab / Shift-Tab：智能缩进 —— 代码块内插空格；列表内 sink/lift；表格内由 tiptap-table 处理；
 *     正文无选区时插入/删除 4 个空格；其余调块级 indent。
 *   - Mod-s：立即保存（由外部通过 ref 注入 flush 函数）。
 */
export function createKeyboardExtension(flushSaveRef: React.MutableRefObject<() => void>) {
  return Extension.create({
    name: "nowenKeyboard",
    addKeyboardShortcuts() {
      const editor = this.editor as any;

      // content-visibility 会跳过屏外段落的布局，原生跳转可能把光标留在
      // 容器边界，首字与后续文字落入不同段落。先按文档位置落到文本内。
      const moveToEdge = (end: boolean) => {
        const { view, state } = this.editor;
        if (view.composing || !view.dom.closest(".nowen-tiptap-viewport-opt")) return false;
        const boundary = state.doc.resolve(end ? state.doc.content.size : 0);
        const cursor = TextSelection.findFrom(boundary, end ? -1 : 1, true);
        if (!cursor) return false;
        view.dispatch(state.tr.setSelection(cursor).scrollIntoView());
        return true;
      };

      const isInCodeBlock = () => editor.isActive("codeBlock");
      const isInTable = () => editor.isActive("table");
      const isInTaskList = () => editor.isActive("taskList") || editor.isActive("taskItem");
      const isInBulletOrOrdered = () =>
        editor.isActive("bulletList") || editor.isActive("orderedList") || editor.isActive("listItem");

      const handleEnterInCodeBlock = () => {
        if (!isInCodeBlock()) return false;
        return insertCodeBlockNewline(editor.view);
      };

      const handleTab = (delta: 1 | -1) => {
        // 表格：交给 tiptap-table 默认的 goToNextCell/goToPreviousCell
        if (isInTable()) return false;

        // 代码块：插入 / 删除 2 个空格
        if (isInCodeBlock()) {
          if (delta === 1) {
            editor.chain().focus().insertContent("  ").run();
            return true;
          } else {
            // Shift+Tab：若光标前有至多 2 个空格则删掉
            const { state } = editor;
            const { from, empty } = state.selection;
            if (!empty) return false;
            const before = state.doc.textBetween(Math.max(0, from - 2), from, "\n", "\n");
            const strip = before.endsWith("  ") ? 2 : before.endsWith(" ") ? 1 : 0;
            if (strip === 0) return true; // 阻止默认行为但不删
            editor.chain().focus().deleteRange({ from: from - strip, to: from }).run();
            return true;
          }
        }

        // 列表内的 Tab 只调整列表层级，不退化为块级视觉缩进。
        if (isInTaskList()) {
          if (delta === 1) {
            editor.chain().focus().sinkListItem("taskItem").run();
          } else {
            editor.chain().focus().liftListItem("taskItem").run();
          }
          return true;
        }
        if (isInBulletOrOrdered()) {
          const changed = delta === 1
            ? editor.chain().focus().sinkListItem("listItem").run()
            : editor.chain().focus().liftListItem("listItem").run();
          if (changed) normalizeAdjacentLists(editor);
          return true;
        }

        if (handleFirstLineTab(editor, delta)) return true;

        // 正文无选区时：Tab 插入 4 个空格，Shift+Tab 删除（Issue #915）。
        // 有选区、或 Shift+Tab 没有可删的空格时，仍按块级视觉缩进处理。
        if (editor.isEditable) {
          const tabSpaces = delta === 1 ? insertTabSpaces : removeTabSpaces;
          if (tabSpaces(editor.state, editor.view.dispatch)) return true;
        }

        // 仅普通块级内容使用视觉缩进。
        return editor.chain().focus().changeIndent(delta).run();
      };

      // 列表项内 Enter：空项 lift 跳出，非空项 split 出新项。
      // 显式接管全部分支（不依赖 listItem 内置 keymap fallthrough），
      // 避免 tiptap 多 keymap plugin 顺序 / IndentExtension 全局属性
      // 干扰下出现「输入内容也被一次回车跳出列表」的诡异行为。
      const handleEnterInListItem = () => {
        const { state } = editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const $from = selection.$from;
        // 自下往上找最近的 listItem / taskItem
        for (let depth = $from.depth; depth > 0; depth--) {
          const node = $from.node(depth);
          const typeName = node.type.name;
          if (typeName !== "listItem" && typeName !== "taskItem") continue;
          // 判定「空 li」：单段落 + 无文本 + 段落内容尺寸为 0
          const isEmpty =
            node.childCount === 1 &&
            node.textContent === "" &&
            !!node.firstChild &&
            node.firstChild.content.size === 0;
          if (isEmpty) {
            return editor.chain().focus().liftListItem(typeName).run();
          }
          // 非空 li：显式 split，并强制 return true 阻止后续 keymap 再触发一次。
          return editor.chain().focus().splitListItem(typeName).run();
        }
        return false;
      };

      return {
        Backspace: () => {
          const { state } = editor;
          const { selection } = state;
          if (!selection.empty) return false;
          if (editor.isEditable && backspaceTabSpaces(state, editor.view.dispatch)) {
            return true;
          }
          const { $from } = selection;
          if ($from.parentOffset !== 0) return false;
          const parent = $from.parent;
          const parentType = parent.type.name;
          // 行首 Backspace：若有 indent > 0 则先减缩进
          const currentIndent = (parent.attrs as any).indent || 0;
          if (currentIndent > 0) {
            return (editor as any).chain().focus().changeIndent(-1).run();
          }
          // heading → paragraph
          if (parentType === "heading") {
            const paragraphType = state.schema.nodes.paragraph;
            if (!paragraphType) return false;
            const depth = $from.depth;
            const tr = state.tr.setBlockType($from.before(depth), $from.after(depth), paragraphType);
            editor.view.dispatch(tr.scrollIntoView());
            return true;
          }
          return false;
        },
        "Meta-ArrowDown": () => moveToEdge(true),
        "Meta-ArrowUp": () => moveToEdge(false),
        "Ctrl-End": () => moveToEdge(true),
        "Ctrl-Home": () => moveToEdge(false),
        Tab: () => handleTab(1),
        "Shift-Tab": () => handleTab(-1),
        "Shift-Enter": () => handleEnterInCodeBlock(),
        Enter: () => handleEnterInCodeBlock() || handleEnterInListItem(),
        "Mod-s": () => {
          flushSaveRef.current?.();
          return true; // 返回 true 阻止浏览器默认的"保存网页"对话框
        },
      };
    },
  });
}
