import type { Editor, JSONContent } from "@tiptap/core";
import { Fragment, type Node } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { history as createHistory } from "@tiptap/pm/history";
import { ENCRYPTED_BLOCK_LANGUAGE, readEncryptedBlock } from "./blockDocument";
import { readEncryptedRichTextContent, validateEncryptedNotePlaintext } from "./noteDocument";
import { createPlainTextParagraphNodes } from "@/lib/tiptapEditorCommands";

export function removeTiptapBlockEncryption(editor: Editor, position: number, node: Node, plaintext: string) {
  if (editor.isDestroyed || !editor.isEditable || !editor.state.doc.nodeAt(position)?.eq(node)) throw new Error("加密区域已更改");
  const { originalFormat } = readEncryptedBlock(node.textContent, node.attrs.language);
  let content: Fragment;
  if (originalFormat === "markdown") {
    // 按原文插入，避免把用户输入的 HTML 当成页面元素。
    content = Fragment.fromArray(createPlainTextParagraphNodes(editor.schema, plaintext));
  } else {
    const doc = readEncryptedRichTextContent(plaintext);
    // 选区可能只占原段落的一部分，不能复用仍在正文里的块 ID。
    function clearIds(item: JSONContent) {
      if (item.attrs) delete item.attrs.blockId;
      item.content?.forEach(clearIds);
    }
    clearIds(doc);
    const restored = editor.schema.nodeFromJSON(doc);
    restored.check();
    content = restored.content;
  }
  const at = editor.state.doc.resolve(position);
  if (!content.size || !at.parent.canReplace(at.index(), at.index() + 1, content)) throw new Error("无法还原加密区域");
  editor.view.dispatch(editor.state.tr.replaceWith(position, position + node.nodeSize, content));
}

/** Keep the selected rich-text structure in the temporary editor, including basic marks. */
export function prepareTiptapSelectionEncryption(editor: Editor) {
  const { selection, doc } = editor.state;
  if (!editor.isEditable || editor.isDestroyed || selection.empty || !(selection instanceof TextSelection)) throw new Error("Select editable text");
  const content = selection.content().content.toJSON();
  const plaintext = JSON.stringify({ type: "doc", content });
  validateEncryptedNotePlaintext(plaintext, "tiptap-json");
  let unsupported = false;
  doc.nodesBetween(selection.from, selection.to, (node) => {
    if (node.type.name === "codeBlock") unsupported = true;
  });
  if (unsupported || !doc.textBetween(selection.from, selection.to).trim()) throw new Error("Select ordinary text");
  return { plaintext, format: "tiptap-json" as const, commit: (source: string) => {
    readEncryptedBlock(source);
    if (editor.isDestroyed || !editor.isEditable || editor.state.doc !== doc) throw new Error("Encrypted selection changed");
    // Reinitialise only the history plugin so undo cannot restore the selected plaintext.
    const history = editor.state.plugins.find((plugin) => plugin.spec.key === createHistory().spec.key);
    if (!history) throw new Error("Editor history unavailable");
    const node = editor.schema.nodes.codeBlock.create({ language: ENCRYPTED_BLOCK_LANGUAGE }, editor.schema.text(source));
    const transaction = editor.state.tr.replaceRangeWith(selection.from, selection.to, node).setMeta("addToHistory", false);
    editor.view.dispatch(transaction);
    const plugins = editor.state.plugins;
    editor.view.updateState(editor.state.reconfigure({ plugins: plugins.filter((plugin) => plugin !== history) }));
    editor.view.updateState(editor.state.reconfigure({ plugins }));
  } };
}
