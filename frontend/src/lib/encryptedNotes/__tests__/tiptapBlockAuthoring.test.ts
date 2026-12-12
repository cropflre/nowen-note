import { expect, it } from "vitest";
import type { Editor } from "@tiptap/core";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import fixture from "./fixtures/envelope-v1.json";
import { prepareTiptapSelectionEncryption, removeTiptapBlockEncryption } from "../tiptapBlockAuthoring";

const source = JSON.stringify({ ...fixture.envelope, kind: "block", originalFormat: "tiptap-json" });
function makeEditor(type = "paragraph", mark = "bold") {
  const schema = new Schema({ nodes: {
    doc: { content: "block+" }, paragraph: { content: "inline*", group: "block" },
    codeBlock: { content: "text*", group: "block", code: true, attrs: { language: { default: null } } }, text: { group: "inline" },
  }, marks: { bold: {}, link: {} } });
  const doc = schema.nodes.doc.create(null, [schema.nodes[type].create(null, [schema.text("Public "), schema.text("private", [schema.marks[mark].create()]), schema.text(" after")])]);
  let state = EditorState.create({ doc, schema, plugins: [history()], selection: TextSelection.create(doc, 8, 15) });
  const dispatch = (transaction: Transaction) => { state = state.apply(transaction); };
  const editor = { isEditable: true, isDestroyed: false, schema, get state() { return state; }, view: {
    dispatch, updateState(next: EditorState) { state = next; },
  } } as unknown as Editor;
  return { editor, dispatch, getState: () => state };
}
it("keeps selected rich-text marks and public neighbours, then removes plaintext from undo", () => {
  const { editor, dispatch, getState } = makeEditor();
  dispatch(getState().tr.insertText("!", getState().doc.content.size - 1));
  const selected = prepareTiptapSelectionEncryption(editor);
  expect(JSON.parse(selected.plaintext)).toMatchObject({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "private", marks: [{ type: "bold" }] }] }] });
  selected.commit(source);
  expect(getState().doc.toJSON()).toMatchObject({ content: [{ type: "paragraph" }, { type: "codeBlock", attrs: { language: "nowen-encrypted-v1" } }, { type: "paragraph" }] });
  expect(getState().doc.textContent).toContain("Public "); expect(getState().doc.textContent).toContain(" after!"); expect(getState().doc.textContent).not.toContain("private");
  expect(undo(getState(), dispatch)).toBe(false);
  dispatch(getState().tr.insertText("public edit", 1));
  expect(undo(getState(), dispatch)).toBe(true); expect(getState().doc.textContent).not.toContain("private");
});
it("refuses code blocks, unsupported marks, stale documents and revoked write access", () => {
  expect(() => prepareTiptapSelectionEncryption(makeEditor("codeBlock").editor)).toThrow();
  expect(() => prepareTiptapSelectionEncryption(makeEditor("paragraph", "link").editor)).toThrow();
  const changed = makeEditor(); const selected = prepareTiptapSelectionEncryption(changed.editor);
  changed.dispatch(changed.getState().tr.insertText("newer", 1));
  expect(() => selected.commit(source)).toThrow(); expect(changed.getState().doc.textContent).toContain("private");
  const readonly = makeEditor(); const pending = prepareTiptapSelectionEncryption(readonly.editor);
  Object.defineProperty(readonly.editor, "isEditable", { value: false });
  expect(() => pending.commit(source)).toThrow(); expect(readonly.getState().doc.textContent).toContain("private");
});

it("DCC-002: 解除局部加密保留富文本格式、前后正文及撤销边界", () => {
  const { editor, dispatch, getState } = makeEditor();
  const selected = prepareTiptapSelectionEncryption(editor);
  selected.commit(source);
  const encrypted = getState().doc;
  removeTiptapBlockEncryption(editor, encrypted.firstChild!.nodeSize, encrypted.child(1), selected.plaintext);
  expect(getState().doc.textContent).toBe("Public private after");
  expect(getState().doc.child(1).firstChild?.marks[0]?.type.name).toBe("bold");
  expect(undo(getState(), dispatch)).toBe(true);
  expect(getState().doc.eq(encrypted)).toBe(true);
});

it("DCC-004: 富文本解除加密拒绝覆盖已更新的区域和只读内容", () => {
  const { editor, dispatch, getState } = makeEditor();
  const selected = prepareTiptapSelectionEncryption(editor);
  selected.commit(source);
  const encrypted = getState().doc;
  const pos = encrypted.firstChild!.nodeSize;
  const remove = () => removeTiptapBlockEncryption(editor, pos, encrypted.child(1), selected.plaintext);
  Object.defineProperty(editor, "isEditable", { value: false, configurable: true });
  expect(remove).toThrow(); expect(getState().doc).toBe(encrypted);
  Object.defineProperty(editor, "isEditable", { value: true });
  dispatch(getState().tr.insertText("更新", pos + 1));
  const updated = getState().doc;
  expect(remove).toThrow(); expect(getState().doc).toBe(updated);
});

it("富文本中的 Markdown 加密块按多行原文还原，不解析 HTML", () => {
  const { editor, getState } = makeEditor();
  prepareTiptapSelectionEncryption(editor).commit(JSON.stringify({ ...fixture.envelope, kind: "block" }));
  const encrypted = getState().doc;
  removeTiptapBlockEncryption(editor, encrypted.firstChild!.nodeSize, encrypted.child(1), "<b>原文</b>\n\n下一行");
  expect(getState().doc.toJSON().content.map((item: { content?: { text: string }[] }) => item.content?.[0]?.text)).toEqual(["Public ", "<b>原文</b>", undefined, "下一行", " after"]);
});
