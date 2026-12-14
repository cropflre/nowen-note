import { useCallback, useEffect, useRef, useState } from "react";
import type { NoteEditorHandle } from "@/components/editors/types";
import { subscribeEditorContentChanged } from "@/lib/editorContentEvents";
import {
  analyzeLines,
  parseNoteLines,
  type ChapterAnalysis,
  type NovelLine,
  type NovelRuleOverrides,
  type NovelVoiceProfile,
} from "@/lib/novelEngine";
import type { Note } from "@/types";

/** 停笔这么久才扫描，避免边打字边跳动 */
export const SCAN_DELAY_MS = 800;

export interface ChapterScan {
  noteId: string;
  lines: readonly NovelLine[];
  analysis: ChapterAnalysis;
}

/** 优先读编辑器里尚未保存的正文；编辑器不支持按行读取时退回快照或已保存内容。 */
export function readChapterLines(note: Note, editor: NoteEditorHandle | null): readonly NovelLine[] {
  const live = editor?.getDocumentLines?.();
  if (live) return live;
  const { content, contentText } = editor?.getSnapshot?.() || note;
  return parseNoteLines({ content, contentText, contentFormat: note.contentFormat || "tiptap-json" })?.lines || [];
}

interface ChapterAnalysisInput {
  note: Note;
  editor: () => NoteEditorHandle | null;
  enabled: boolean;
  characters: readonly NovelVoiceProfile[];
  rules: NovelRuleOverrides;
  strictMode: boolean;
}

/** 在本机扫描当前章节，全程不联网。 */
export function useChapterAnalysis(input: ChapterAnalysisInput) {
  const { enabled, characters, rules, strictMode } = input;
  const noteId = input.note.id;
  const [scan, setScan] = useState<ChapterScan | null>(null);
  const [pending, setPending] = useState(false);
  const latest = useRef(input);
  latest.current = input;
  const timer = useRef<number | undefined>(undefined);

  const scanNow = useCallback((): ChapterScan => {
    window.clearTimeout(timer.current);
    const { note, editor, ...options } = latest.current;
    const lines = readChapterLines(note, editor());
    const next = { noteId: note.id, lines, analysis: analyzeLines(lines, options) };
    setScan(next);
    setPending(false);
    return next;
  }, []);

  // 打开面板、切换笔记、修改规则或角色后立即出结果
  useEffect(() => {
    if (enabled) scanNow();
  }, [enabled, noteId, characters, rules, strictMode, scanNow]);

  useEffect(() => {
    if (!enabled) return;
    const unsubscribe = subscribeEditorContentChanged((changedId) => {
      if (changedId !== noteId) return;
      setPending(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(scanNow, SCAN_DELAY_MS);
    });
    return () => {
      unsubscribe();
      window.clearTimeout(timer.current);
      setPending(false);
    };
  }, [enabled, noteId, scanNow]);

  return { scan: scan && scan.noteId === noteId ? scan : null, pending, scanNow };
}
