import React, { useCallback, useEffect, useRef, useState } from "react";
import { Editor } from "@tiptap/react";
import { toast } from "@/lib/toast";
import { Note } from "@/types";
import { applyCapturedTextFormat, captureTextFormat, type CapturedTextFormat } from "@/lib/formatPainter";
import type { TFunction } from "i18next";
import type { Setter, BubblePosition, TableBubble } from "./bubbleTypes";

interface FormatPainterOptions {
  t: TFunction;
  editor: Editor | null;
  editable: boolean;
  isGuest: boolean;
  note: Note;
  setBubble: Setter<BubblePosition>;
  setImageBubble: Setter<BubblePosition>;
  setTableBubble: Setter<TableBubble>;
  noteRef: React.MutableRefObject<Note>;
}

export function useFormatPainter({
  t,
  editor,
  editable,
  isGuest,
  note,
  setBubble,
  setImageBubble,
  setTableBubble,
  noteRef,
}: FormatPainterOptions) {
  const [formatPainterArmed, setFormatPainterArmed] = useState(false);
  const formatPainterRef = useRef<CapturedTextFormat | null>(null);
  const formatPainterSourceRef = useRef<{ from: number; to: number; noteId: string } | null>(null);
  const formatPainterApplyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const formatPainterPointerSelectingRef = useRef(false);
  const applyingFormatPainterRef = useRef(false);

  const cancelFormatPainter = useCallback((announce = false) => {
    if (formatPainterApplyTimerRef.current) {
      clearTimeout(formatPainterApplyTimerRef.current);
      formatPainterApplyTimerRef.current = null;
    }
    formatPainterRef.current = null;
    formatPainterSourceRef.current = null;
    formatPainterPointerSelectingRef.current = false;
    applyingFormatPainterRef.current = false;
    setFormatPainterArmed(false);
    if (announce) {
      toast.info(t("tiptap.formatPainterCancelled", { defaultValue: "已取消格式刷" }));
    }
  }, [t]);

  const toggleFormatPainter = useCallback(() => {
    if (!editor || !editable || isGuest) {
      toast.info(t("tiptap.formatPainterReadonly", { defaultValue: "当前文档不可使用格式刷" }));
      return;
    }
    if (formatPainterRef.current) {
      cancelFormatPainter(true);
      return;
    }

    const captured = captureTextFormat(editor);
    if (!captured.ok) {
      const message = captured.reason === "empty-selection"
        ? t("tiptap.formatPainterSelectSource", { defaultValue: "请先选择一段源文本" })
        : captured.reason === "unsupported-selection"
          ? t("tiptap.formatPainterUnsupportedSource", { defaultValue: "请选择普通文本作为格式来源" })
          : t("tiptap.formatPainterNoText", { defaultValue: "所选内容没有可复制的文本格式" });
      toast.info(message);
      return;
    }
    if (!captured.format) {
      toast.info(t("tiptap.formatPainterNoText", { defaultValue: "所选内容没有可复制的文本格式" }));
      return;
    }

    formatPainterRef.current = captured.format;
    formatPainterSourceRef.current = {
      from: editor.state.selection.from,
      to: editor.state.selection.to,
      noteId: note.id,
    };
    setFormatPainterArmed(true);
    setBubble((current) => ({ ...current, open: false }));
    setImageBubble((current) => ({ ...current, open: false }));
    setTableBubble((current) => ({ ...current, open: false }));
    toast.info(t("tiptap.formatPainterChooseTarget", { defaultValue: "格式已复制，请选择目标文本" }));
  }, [cancelFormatPainter, editable, editor, isGuest, note.id, setBubble, setImageBubble, setTableBubble, t]);

  useEffect(() => {
    if (!formatPainterArmed || !editor || !editable || isGuest || editor.isDestroyed) return;

    let editorDom: HTMLElement;
    try {
      editorDom = editor.view.dom;
    } catch {
      return;
    }

    const attemptApply = () => {
      const format = formatPainterRef.current;
      const sourceSelection = formatPainterSourceRef.current;
      if (!format || !sourceSelection || applyingFormatPainterRef.current) return;
      if (sourceSelection.noteId !== noteRef.current.id) {
        cancelFormatPainter();
        return;
      }

      const { selection } = editor.state;
      if (selection.empty) return;
      if (selection.from === sourceSelection.from && selection.to === sourceSelection.to) return;

      applyingFormatPainterRef.current = true;
      const result = applyCapturedTextFormat(editor, format);
      applyingFormatPainterRef.current = false;

      if (!result.ok) {
        if (result.reason === "empty-selection") return;
        cancelFormatPainter();
        toast.info(t("tiptap.formatPainterUnsupportedTarget", {
          defaultValue: "该目标包含不支持的复杂节点，格式刷已取消",
        }));
        return;
      }

      cancelFormatPainter();
      setBubble((current) => ({ ...current, open: false }));
      toast.success(result.degraded
        ? t("tiptap.formatPainterAppliedInlineOnly", { defaultValue: "格式已应用；跨段内容保留原有段落类型" })
        : t("tiptap.formatPainterApplied", { defaultValue: "格式已应用" }));
    };

    const scheduleApply = (delay = 140) => {
      if (!formatPainterRef.current) return;
      if (formatPainterApplyTimerRef.current) clearTimeout(formatPainterApplyTimerRef.current);
      formatPainterApplyTimerRef.current = setTimeout(() => {
        formatPainterApplyTimerRef.current = null;
        attemptApply();
      }, delay);
    };

    const handleSelectionUpdate = () => {
      if (!formatPainterRef.current || formatPainterPointerSelectingRef.current) return;
      scheduleApply();
    };
    const handleTransaction = ({ transaction }: any) => {
      if (!formatPainterRef.current || applyingFormatPainterRef.current) return;
      if (transaction.docChanged && !transaction.getMeta("formatPainter")) {
        cancelFormatPainter();
      }
    };
    const handleBlur = () => {
      window.setTimeout(() => {
        if (formatPainterRef.current && !editor.isDestroyed && !editor.isFocused) {
          cancelFormatPainter();
        }
      }, 0);
    };
    const handlePointerDown = () => {
      if (!formatPainterRef.current) return;
      formatPainterPointerSelectingRef.current = true;
      if (formatPainterApplyTimerRef.current) {
        clearTimeout(formatPainterApplyTimerRef.current);
        formatPainterApplyTimerRef.current = null;
      }
    };
    const handlePointerUp = () => {
      if (!formatPainterPointerSelectingRef.current) return;
      formatPainterPointerSelectingRef.current = false;
      // 留出短暂窗口等待 ProseMirror 将鼠标松手后的 DOM 选区同步进 editor.state.selection
      scheduleApply(40);
    };

    editor.on("selectionUpdate", handleSelectionUpdate);
    editor.on("transaction", handleTransaction);
    editor.on("blur", handleBlur);
    editorDom.addEventListener("pointerdown", handlePointerDown, { passive: true });
    window.addEventListener("pointerup", handlePointerUp, { passive: true });
    window.addEventListener("pointercancel", handlePointerUp, { passive: true });

    return () => {
      editor.off("selectionUpdate", handleSelectionUpdate);
      editor.off("transaction", handleTransaction);
      editor.off("blur", handleBlur);
      editorDom.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
      if (formatPainterApplyTimerRef.current) clearTimeout(formatPainterApplyTimerRef.current);
    };
  }, [cancelFormatPainter, editable, editor, formatPainterArmed, isGuest, noteRef, setBubble, t]);

  useEffect(() => {
    cancelFormatPainter();
  }, [cancelFormatPainter, editable, isGuest, note.id]);

  useEffect(() => {
    if (!formatPainterArmed) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelFormatPainter(true);
      }
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [cancelFormatPainter, formatPainterArmed]);

  return { formatPainterArmed, formatPainterRef, toggleFormatPainter };
}
