import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PlainTextEditor from "../PlainTextEditor";
import type { Note } from "@/types";
import type { NoteEditorHandle } from "../editors/types";
import { loadDraft } from "@/lib/draftStorage";
import { stabilizeNoteContentForPersistence } from "@/lib/noteContentPersistence";
import { resolveNoteEditorKind } from "@/lib/noteEditorRouting";

const mocks = vi.hoisted(() => ({ saveAs: vi.fn() }));
vi.mock("file-saver", () => ({ saveAs: mocks.saveAs }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const literal = '  # heading\n**bold**\n<img src="blob:literal">\n{"type":"doc"}\n\t  \n';
const note = { id: "txt-test", title: "TXT", content: literal, contentText: literal, contentFormat: "plaintext", version: 1 } as Note;
let root: Root;
let host: HTMLDivElement;
const onUpdate = vi.fn();
const onLocalUpdate = vi.fn();
let handle: React.RefObject<NoteEditorHandle | null>;
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks(); localStorage.clear();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  handle = React.createRef<NoteEditorHandle>();
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });
function render(overrides: Partial<React.ComponentProps<typeof PlainTextEditor>> = {}) {
  act(() => root.render(<PlainTextEditor key={note.id} ref={handle} note={note} onUpdate={onUpdate} onLocalUpdate={onLocalUpdate} {...overrides} />));
}
function typeText(value: string) {
  const textarea = host.querySelector("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
it("shows literal Markdown, HTML and JSON with no formatted preview or toolbar", () => {
  render();
  expect(host.querySelector("textarea")!.value).toBe(literal);
  expect(host.querySelector("img, iframe, .ProseMirror, .cm-editor")).toBeNull();
  expect(resolveNoteEditorKind("plaintext")).toBe("plaintext");
  expect(stabilizeNoteContentForPersistence(literal, "plaintext")).toBe(literal);
});
it("mirrors typing immediately, protects an exact draft and saves the latest text after debounce", () => {
  render(); typeText("# first"); typeText(literal + "new  ");
  expect(onUpdate).not.toHaveBeenCalled();
  expect(onLocalUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ content: literal + "new  ", _noteId: note.id }));
  expect(loadDraft(note.id)?.content).toBe(literal + "new  ");
  act(() => vi.advanceTimersByTime(500));
  expect(onUpdate).toHaveBeenCalledTimes(1);
  expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ content: literal + "new  ", contentText: literal + "new  ", _saveGeneration: 1 }));
});
it("flushes pending typing on unmount and returns an exact snapshot", () => {
  render(); typeText("trailing  \n\n");
  expect(handle.current!.getSnapshot!()).toEqual({ content: "trailing  \n\n", contentText: "trailing  \n\n", title: "TXT" });
  act(() => root.unmount());
  expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ content: "trailing  \n\n", _noteId: note.id }));
});
it("late acknowledgements and old props cannot replace newer local text", () => {
  render(); typeText("first"); act(() => vi.advanceTimersByTime(500)); typeText("second");
  act(() => handle.current!.acknowledgeSave!({ noteId: note.id, version: 2, content: "first", saveGeneration: 1, preserveLocalEditor: true }));
  render({ note: { ...note, content: "first", version: 2 } });
  expect(host.querySelector("textarea")!.value).toBe("second");
  expect(loadDraft(note.id)?.content).toBe("second");
});
const area = () => host.querySelector("textarea")!;
/** 主编辑区的一次保存：先把送出的内容写进当前笔记，服务器存好后再给回执，最后换上新版本号。 */
function saveInMainPane(content: string, saveGeneration: number, version: number) {
  act(() => vi.advanceTimersByTime(500));
  const saved = { ...note, content, contentText: content };
  render({ note: { ...saved, version: version - 1 } });
  // 纯文本原样存下，和编辑器里的一样，这时主编辑区带的是 preserveLocalEditor。
  act(() => handle.current!.acknowledgeSave!({ noteId: note.id, version, content, saveGeneration, preserveLocalEditor: true }));
  render({ note: { ...saved, version } });
  return saved;
}
it("DCC-004: 自己存过以后，别的设备又改了同一篇就换上新内容，光标留在原来的文字旁", () => {
  render(); typeText("第一段本机写的");
  const saved = saveInMainPane("第一段本机写的", 1, 2);
  act(() => { area().focus(); area().setSelectionRange(3, 5); });
  const remote = "另一台设备加在前面\n第一段本机写的\n另一台设备加在后面";
  render({ note: { ...saved, version: 3, content: remote, contentText: remote, title: "那边改的标题" } });
  expect(area().value).toBe(remote);
  expect(remote.slice(area().selectionStart, area().selectionEnd)).toBe("本机");
  expect(host.querySelector("input")!.value).toBe("那边改的标题");
  act(() => vi.advanceTimersByTime(1000));
  expect(onUpdate).toHaveBeenCalledTimes(1);
});
it("DCC-004: 恢复历史版本或处理完冲突后换上选定的正文，不再停在刚才打的字上", () => {
  render(); typeText("刚打的字");
  act(() => handle.current!.discardPending!());
  render({ note: { ...note, version: 5, content: "历史版本", contentText: "历史版本", title: "历史标题" } });
  expect([area().value, host.querySelector("input")!.value]).toEqual(["历史版本", "历史标题"]);
  act(() => vi.advanceTimersByTime(1000));
  expect(onUpdate).not.toHaveBeenCalled();
});
it("DCC-004: 置顶之类的结果带回早先存的正文时，不盖掉之后打的字，也不取消它的保存", () => {
  render(); typeText("一");
  const saved = saveInMainPane("一", 1, 2);
  typeText("一二");
  render({ note: { ...saved, version: 3, isPinned: 1 } });
  act(() => vi.advanceTimersByTime(500));
  render({ note: { ...saved, version: 3, isPinned: 1, content: "一二", contentText: "一二" } });
  render({ note: { ...saved, version: 3, isPinned: 1 } });
  expect(area().value).toBe("一二");
  expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ content: "一二" }));
});
it("supports empty text, readonly access and guest drafts stay out of local storage", () => {
  render(); typeText(""); act(() => handle.current!.flushSave());
  expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ content: "", contentText: "" }));
  render({ editable: false }); typeText("forbidden");
  expect(handle.current!.getSnapshot!()?.content).toBe("");
  expect(host.querySelector("input")!.readOnly).toBe(true);
  expect(host.querySelector("textarea")!.readOnly).toBe(true);
  localStorage.clear(); render({ isGuest: true }); typeText("guest");
  expect(loadDraft(note.id)).toBeNull();
});
it("exports the current unsaved content as a text/plain .txt file", () => {
  render(); typeText(literal + "unsaved"); act(() => host.querySelector("button")!.click());
  const [blob, filename, options] = mocks.saveAs.mock.calls[0];
  expect(blob.type).toBe("text/plain;charset=utf-8");
  expect(blob.size).toBe(new Blob([literal + "unsaved"]).size);
  expect(filename).toBe("TXT.txt"); expect(options.autoBom).toBe(false);
});
