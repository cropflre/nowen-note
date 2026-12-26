import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { saveAs } from "file-saver";
import type { NoteEditorHandle, NoteEditorProps, NoteEditorUpdatePayload } from "./editors/types";
import { saveDraft } from "@/lib/draftStorage";
import { isAndroidNative, saveBlobToSystemFile } from "@/lib/nativeImageSave";
import { consumeSearchLocate, subscribeSearchLocate } from "@/lib/searchLocate";
import { toast } from "@/lib/toast";
import { notifyEditorContentChanged } from "@/lib/editorContentEvents";
import { applyLineEditsToText, splitSourceLines } from "@/lib/editorLineModel";
import { EditorOwnContent } from "@/lib/editorOwnContent";
import { parsePlainTextLines } from "@/lib/novelEngine";
import { textChanges } from "@/lib/textChanges";

/** Approximates the line position by its share of the textarea's scroll height. */
function scrollToLine(el: HTMLTextAreaElement, lineIndex: number, totalLines: number) {
  el.scrollTop = Math.max(0, (lineIndex / Math.max(1, totalLines)) * el.scrollHeight - el.clientHeight / 2);
}

/** 正文从 before 变成 after 以后，原来的位置落到哪里。 */
const movedPosition = (before: string, after: string, at: number) => textChanges(before, after)
  .reduce((next, { from, to, insert }) => (from < at ? next + insert.length - (Math.min(to, at) - from) : next), at);

/** TXT never passes through Markdown, HTML or JSON parsing. */
const PlainTextEditor = forwardRef<NoteEditorHandle, NoteEditorProps>(function PlainTextEditor(
  { note, onUpdate, onLocalUpdate, onHeadingsChange, editable = true, isGuest = false }, ref,
) {
  const { t } = useTranslation();
  const [content, setContent] = useState(note.content);
  const [title, setTitle] = useState(note.title);
  const snapshot = useRef({ content: note.content, contentText: note.content, title: note.title });
  const undoStack = useRef<string[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const latest = useRef({ onUpdate, editable });
  latest.current = { onUpdate, editable };
  const ownContent = useRef(new EditorOwnContent());
  const seenContent = useRef(note.content);
  const caret = useRef<[number, number] | null>(null);
  const pending = useRef<(NoteEditorUpdatePayload & { content: string }) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const flushSave = useCallback(() => {
    clearTimeout(timer.current);
    const payload = pending.current;
    pending.current = null;
    if (!payload) return;
    latest.current.onUpdate({ ...payload, _saveGeneration: ownContent.current.emit(payload._noteId!, snapshot, payload.content) });
  }, []);

  useImperativeHandle(ref, () => ({
    flushSave, getSnapshot: () => snapshot.current, isReady: () => true,
    discardPending: () => {
      clearTimeout(timer.current);
      pending.current = null;
      // 调用方已取走当前内容：之后外部写回的早先正文要能载入。
      ownContent.current.handOver(snapshot.current.content);
    },
    acknowledgeSave: (ack) => ownContent.current.acknowledge(ack),
    getAgentSelection: () => {
      const el = textareaRef.current;
      if (!el) return "";
      const start = el.selectionStart ?? 0;
      const end = el.selectionEnd ?? 0;
      return end > start ? el.value.slice(start, end) : "";
    },
    insertMarkdownAtCursor: (text: string) => {
      if (!latest.current.editable) return false;
      const el = textareaRef.current;
      const cur = snapshot.current.content;
      const start = el?.selectionStart ?? cur.length;
      const end = el?.selectionEnd ?? cur.length;
      undoStack.current.push(cur);
      update(`${cur.slice(0, start)}${text}${cur.slice(end)}`, snapshot.current.title);
      return true;
    },
    replaceSelectionWithMarkdown: (text: string) => {
      if (!latest.current.editable) return false;
      const el = textareaRef.current;
      const cur = snapshot.current.content;
      const start = el?.selectionStart ?? cur.length;
      const end = el?.selectionEnd ?? cur.length;
      undoStack.current.push(cur);
      update(`${cur.slice(0, start)}${text}${cur.slice(end)}`, snapshot.current.title);
      return true;
    },
    insertMarkdownAfterSelection: (text: string) => {
      if (!latest.current.editable) return false;
      const el = textareaRef.current;
      const cur = snapshot.current.content;
      const end = el?.selectionEnd ?? cur.length;
      undoStack.current.push(cur);
      update(`${cur.slice(0, end)}\n\n${text}${cur.slice(end)}`, snapshot.current.title);
      return true;
    },
    prependMarkdown: (text: string) => {
      if (!latest.current.editable) return false;
      const cur = snapshot.current.content;
      undoStack.current.push(cur);
      update(cur ? `${text}\n\n${cur}` : text, snapshot.current.title);
      return true;
    },
    appendMarkdown: (text: string) => {
      if (!latest.current.editable) return false;
      const cur = snapshot.current.content;
      undoStack.current.push(cur);
      update(cur ? `${cur}\n\n${text}` : text, snapshot.current.title);
      return true;
    },
    undoLastEdit: () => {
      if (!latest.current.editable || undoStack.current.length === 0) return false;
      const prev = undoStack.current.pop()!;
      update(prev, snapshot.current.title);
      return true;
    },
    scrollToText: (snippet: string) => {
      const el = textareaRef.current;
      if (!el || !snippet.trim()) return false;
      const idx = el.value.indexOf(snippet.trim().slice(0, 120));
      if (idx < 0) return false;
      el.focus();
      el.setSelectionRange(idx, idx + snippet.trim().slice(0, 120).length);
      return true;
    },
    getDocumentLines: () => parsePlainTextLines(snapshot.current.content),
    revealLineRange: (range) => {
      const el = textareaRef.current;
      const lines = el ? splitSourceLines(el.value) : [];
      const first = lines[range.startLine - 1];
      if (!el || !first) return false;
      const last = lines[Math.min(Math.max(range.endLine ?? range.startLine, range.startLine), lines.length) - 1];
      const from = Math.min(first.from + Math.max((range.column ?? 1) - 1, 0), first.to);
      el.focus();
      el.setSelectionRange(from, range.length ? Math.min(from + range.length, last.to) : last.to);
      scrollToLine(el, range.startLine - 1, lines.length);
      return true;
    },
    applyLineEdits: (edits) => {
      const cur = snapshot.current.content;
      const next = latest.current.editable ? applyLineEditsToText(cur, edits) : null;
      if (next === null || next === cur) return false;
      undoStack.current.push(cur);
      update(next, snapshot.current.title);
      return true;
    },
  }));

  useEffect(() => {
    notifyEditorContentChanged(note.id);
  }, [content, note.id]);

  useEffect(() => {
    const locateInTextarea = (rawQuery: string) => {
      const el = textareaRef.current;
      const needle = rawQuery.trim();
      if (!el || !needle) return;
      const idx = el.value.toLocaleLowerCase().indexOf(needle.toLocaleLowerCase());
      if (idx < 0) return;
      el.focus();
      el.setSelectionRange(idx, idx + needle.length);
      const before = el.value.slice(0, idx);
      scrollToLine(el, before.split("\n").length - 1, el.value.split("\n").length);
    };

    const pending = consumeSearchLocate(note.id);
    if (pending) {
      requestAnimationFrame(() => locateInTextarea(pending.query));
    }
    return subscribeSearchLocate((request) => {
      if (request.targetId !== note.id) return;
      consumeSearchLocate(note.id);
      requestAnimationFrame(() => locateInTextarea(request.query));
    });
  }, [note.id, note.content]);

  useEffect(() => {
    onHeadingsChange?.([]);
  }, [note.id, onHeadingsChange]);

  // 用布局阶段的清理：再晚一步，外层的编辑区已经拆掉，最后几个字就没人接收了。
  useLayoutEffect(() => () => flushSave(), [note.id, flushSave]);

  // 版本号单独变化时跟上新版本号；须排在下面的正文同步之前。
  useEffect(() => {
    ownContent.current.observe(note.id, note.content, note.version);
  }, [note.id, note.content, note.version]);

  useEffect(() => {
    const shown = snapshot.current;
    // 写回的是自己早先发出的旧正文时保留现状，否则会丢掉之后的输入。
    const outside = note.content !== seenContent.current && !ownContent.current.isStaleEcho(note, snapshot, pending.current !== null);
    seenContent.current = note.content;
    if (outside) ownContent.current.adopt(note, snapshot);
    const nextContent = outside ? note.content : shown.content;
    if (nextContent !== shown.content) {
      clearTimeout(timer.current);
      pending.current = null;
      const el = textareaRef.current;
      if (el && document.activeElement === el) {
        caret.current = [movedPosition(shown.content, nextContent, el.selectionStart), movedPosition(shown.content, nextContent, el.selectionEnd)];
      }
    }
    const nextTitle = pending.current ? shown.title : note.title;
    if (nextContent === shown.content && nextTitle === shown.title) return;
    snapshot.current = { content: nextContent, contentText: nextContent, title: nextTitle };
    setContent(nextContent);
    setTitle(nextTitle);
  }, [note]);

  // 光标原来在哪段文字旁边，换上别处改过的正文后还在那里。
  useLayoutEffect(() => {
    if (caret.current) textareaRef.current?.setSelectionRange(...caret.current);
    caret.current = null;
  }, [content]);

  function update(nextContent: string, nextTitle: string) {
    if (!editable) return;
    snapshot.current = { content: nextContent, contentText: nextContent, title: nextTitle };
    setContent(nextContent);
    setTitle(nextTitle);
    const payload = { ...snapshot.current, _noteId: note.id };
    pending.current = payload;
    // Protect typing before debounce fires, including close/refresh and failed saves.
    if (!isGuest) saveDraft({ noteId: note.id, editorMode: "tiptap", contentFormat: "plaintext", ...snapshot.current, baseVersion: note.version, savedAt: Date.now() });
    onLocalUpdate?.(payload);
    clearTimeout(timer.current);
    timer.current = setTimeout(flushSave, 500);
  }

  async function exportTxt() {
    const blob = new Blob([snapshot.current.content], { type: "text/plain;charset=utf-8" });
    // eslint-disable-next-line no-control-regex -- Filenames must exclude control characters.
    const fileName = `${(snapshot.current.title || "Untitled").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")}.txt`;
    try {
      if (isAndroidNative()) await saveBlobToSystemFile({ blob, fileName, mimeType: "text/plain" });
      else saveAs(blob, fileName, { autoBom: false });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("export.exportFailed"));
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-plaintext-editor="">
      <div className="flex shrink-0 items-center gap-2 border-b border-app-border px-4 py-2">
        <input className="min-w-0 flex-1 bg-transparent text-lg font-semibold text-tx-primary outline-none"
          value={title} readOnly={!editable} aria-label={t("tiptap.titlePlaceholder")}
          placeholder={t("tiptap.titlePlaceholder")} onChange={(event) => update(content, event.target.value)} onBlur={flushSave} />
        <button type="button" className="shrink-0 rounded px-2 py-1 text-xs text-tx-secondary hover:bg-app-hover"
          onClick={() => { void exportTxt(); }}>{t("note.format.exportTxt")}</button>
      </div>
      <textarea ref={textareaRef} className="min-h-0 w-full flex-1 resize-none bg-transparent p-4 text-tx-primary outline-none"
        style={{ fontFamily: "var(--note-theme-font-family, var(--editor-font-family, inherit))", fontSize: "var(--note-theme-font-size, var(--editor-font-size, 16px))", lineHeight: 1.7, tabSize: 4 }}
        value={content} readOnly={!editable} aria-label={t("note.format.plainText")}
        spellCheck={false} onChange={(event) => update(event.target.value, title)} onBlur={flushSave} />
    </div>
  );
});

export default PlainTextEditor;
