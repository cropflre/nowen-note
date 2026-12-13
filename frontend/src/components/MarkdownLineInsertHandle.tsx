import React, { useCallback, useEffect, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import { Plus } from "lucide-react";

/**
 * Feishu-style quick insert on a CodeMirror Markdown line:
 * - If the target line is blank, focus the editor and insert `/` at the start so MarkdownSlashMenu opens.
 * - If the target line has content, insert a new line with `/` below it and open MarkdownSlashMenu there.
 */
export function triggerMarkdownLineInsert(view: EditorView, lineNumber: number): boolean {
  if (!view.dom.isConnected || view.state.readOnly || !view.state.facet(EditorView.editable)) {
    return false;
  }
  const safeLineNum = Math.max(1, Math.min(lineNumber, view.state.doc.lines));
  const line = view.state.doc.line(safeLineNum);
  // Focus BEFORE dispatch so MarkdownSlashMenu's `view.hasFocus` check passes immediately.
  view.focus();
  if (line.text.trim() === "") {
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: "/" },
      selection: { anchor: line.from + 1 },
      userEvent: "input",
    });
    return true;
  }
  view.dispatch({
    changes: { from: line.to, to: line.to, insert: "\n/" },
    selection: { anchor: line.to + 2 },
    userEvent: "input",
  });
  return true;
}

interface HandlePosition {
  lineNumber: number;
  x: number;
  y: number;
}

interface MarkdownLineInsertHandleProps {
  viewRef: React.RefObject<EditorView | null>;
  containerRef: React.RefObject<HTMLDivElement | null>;
  enabled: boolean;
  suppressed?: boolean;
}

/**
 * Floating Feishu-style `+` line-start insert handle for the CodeMirror Markdown editor
 * (both Live Preview and Source mode).
 */
export default function MarkdownLineInsertHandle({
  viewRef,
  containerRef,
  enabled,
  suppressed = false,
}: MarkdownLineInsertHandleProps) {
  const [pos, setPos] = useState<HandlePosition | null>(null);
  const hoveredLineRef = useRef<number | null>(null);
  const pointerOnHandleRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  const computePositionForLine = useCallback((lineNumber: number): HandlePosition | null => {
    const view = viewRef.current;
    const container = containerRef.current;
    if (!view || !container || !view.dom.isConnected) return null;
    if (lineNumber < 1 || lineNumber > view.state.doc.lines) return null;

    const line = view.state.doc.line(lineNumber);
    const coords = view.coordsAtPos(line.from);
    if (!coords) return null;

    const containerRect = container.getBoundingClientRect();
    const lineHeight = Math.max(20, coords.bottom - coords.top);
    const y = Math.round(coords.top - containerRect.top + (lineHeight - 22) / 2);
    const x = Math.max(2, Math.round(coords.left - containerRect.left - 30));

    // Hide when scrolled outside visible container bounds
    if (y < -12 || y > containerRect.height + 12) return null;
    return { lineNumber, x, y };
  }, [containerRef, viewRef]);

  const syncToActiveEmptyLine = useCallback(() => {
    const view = viewRef.current;
    if (!view || !view.hasFocus) {
      if (hoveredLineRef.current == null) setPos(null);
      return;
    }
    const sel = view.state.selection.main;
    if (!sel.empty) {
      if (hoveredLineRef.current == null) setPos(null);
      return;
    }
    const line = view.state.doc.lineAt(sel.head);
    if (line.text.trim() === "") {
      setPos(computePositionForLine(line.number));
    } else if (hoveredLineRef.current == null) {
      setPos(null);
    }
  }, [computePositionForLine, viewRef]);

  useEffect(() => {
    if (!enabled || suppressed) {
      setPos(null);
      return;
    }
    const container = containerRef.current;
    if (!container) return;

    const schedule = (fn: () => void) => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        fn();
      });
    };

    const onMouseMove = (event: MouseEvent) => {
      if (pointerOnHandleRef.current) return;
      const clientX = event.clientX;
      const clientY = event.clientY;
      schedule(() => {
        const view = viewRef.current;
        if (!view || !view.dom.isConnected) return;
        const contentRect = view.contentDOM.getBoundingClientRect();
        // Clamp X into the content area so hovering in the left margin still resolves the line.
        const probeX = Math.max(contentRect.left + 4, Math.min(clientX, contentRect.right - 4));
        const docPos = view.posAtCoords({ x: probeX, y: clientY });
        if (docPos == null) {
          hoveredLineRef.current = null;
          syncToActiveEmptyLine();
          return;
        }
        const line = view.state.doc.lineAt(docPos);
        hoveredLineRef.current = line.number;
        setPos(computePositionForLine(line.number));
      });
    };

    const onMouseLeave = () => {
      if (pointerOnHandleRef.current) return;
      hoveredLineRef.current = null;
      schedule(syncToActiveEmptyLine);
    };

    const onCursorOrScroll = () => {
      schedule(() => {
        if (hoveredLineRef.current != null) {
          setPos(computePositionForLine(hoveredLineRef.current));
        } else {
          syncToActiveEmptyLine();
        }
      });
    };

    container.addEventListener("mousemove", onMouseMove, { passive: true });
    container.addEventListener("mouseleave", onMouseLeave);
    container.addEventListener("keyup", onCursorOrScroll);
    container.addEventListener("mouseup", onCursorOrScroll);
    container.addEventListener("focusin", onCursorOrScroll);
    container.addEventListener("scroll", onCursorOrScroll, { capture: true, passive: true });

    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      container.removeEventListener("mousemove", onMouseMove);
      container.removeEventListener("mouseleave", onMouseLeave);
      container.removeEventListener("keyup", onCursorOrScroll);
      container.removeEventListener("mouseup", onCursorOrScroll);
      container.removeEventListener("focusin", onCursorOrScroll);
      container.removeEventListener("scroll", onCursorOrScroll, true);
    };
  }, [computePositionForLine, containerRef, enabled, suppressed, syncToActiveEmptyLine, viewRef]);

  if (!enabled || suppressed || !pos) return null;

  return (
    <button
      type="button"
      data-testid="markdown-line-plus"
      aria-label="点击快速插入内容"
      title="点击快速插入内容（输入 / 也可触发）"
      className="nowen-line-plus-btn absolute left-0 top-0 z-20"
      style={{ transform: `translate3d(${pos.x}px, ${pos.y}px, 0)` }}
      onMouseEnter={() => { pointerOnHandleRef.current = true; }}
      onMouseLeave={() => { pointerOnHandleRef.current = false; }}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const view = viewRef.current;
        if (!view) return;
        triggerMarkdownLineInsert(view, pos.lineNumber);
        setPos(null);
      }}
    >
      <Plus size={14} strokeWidth={2.2} />
    </button>
  );
}
