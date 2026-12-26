import { useTranslation } from "react-i18next";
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

export const MARKDOWN_LINE_HANDLE_SIZE = 22;
export const MARKDOWN_LINE_HANDLE_FOLD_GAP = 4;

export interface HandlePosition {
  lineNumber: number;
  x: number;
  y: number;
}

export function computeMarkdownLineHandlePosition(params: {
  lineNumber: number;
  lineCoords: { top: number; bottom: number; left: number };
  containerRect: Pick<DOMRect, "top" | "left" | "height">;
  containerScroll?: { top: number; left: number };
  foldGutterRect?: Pick<DOMRect, "left" | "width"> | null;
}): HandlePosition | null {
  const { lineNumber, lineCoords, containerRect, foldGutterRect } = params;
  const scrollTop = params.containerScroll?.top ?? 0;
  const scrollLeft = params.containerScroll?.left ?? 0;

  const lineHeight = Math.max(20, lineCoords.bottom - lineCoords.top);
  const viewportY = Math.round(
    lineCoords.top - containerRect.top + (lineHeight - MARKDOWN_LINE_HANDLE_SIZE) / 2,
  );

  // Hide when scrolled outside visible container bounds
  if (viewportY < -12 || viewportY > containerRect.height + 12) return null;

  // Keep the `+` handle cleanly to the left of `.cm-foldGutter` so it never overlaps fold toggles.
  const rawViewportX =
    foldGutterRect && foldGutterRect.width > 0
      ? foldGutterRect.left - containerRect.left - MARKDOWN_LINE_HANDLE_SIZE - MARKDOWN_LINE_HANDLE_FOLD_GAP
      : lineCoords.left - containerRect.left - 30;

  const x = Math.max(2, Math.round(rawViewportX + scrollLeft));
  const y = Math.round(viewportY + scrollTop);
  return { lineNumber, x, y };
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
  const { t } = useTranslation();
  const [pos, setPosRaw] = useState<HandlePosition | null>(null);
  const setPos = useCallback((next: HandlePosition | null) => {
    setPosRaw((prev) => {
      if (prev === next) return prev;
      if (prev && next && prev.lineNumber === next.lineNumber && prev.x === next.x && prev.y === next.y) {
        return prev;
      }
      return next;
    });
  }, []);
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
    const foldGutterEl = view.dom.querySelector<HTMLElement>(".cm-foldGutter");
    const foldGutterRect = foldGutterEl ? foldGutterEl.getBoundingClientRect() : null;

    return computeMarkdownLineHandlePosition({
      lineNumber,
      lineCoords: coords,
      containerRect,
      containerScroll: { top: container.scrollTop, left: container.scrollLeft },
      foldGutterRect,
    });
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
      pointerOnHandleRef.current = false;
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
    window.addEventListener("resize", onCursorOrScroll, { passive: true });

    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      container.removeEventListener("mousemove", onMouseMove);
      container.removeEventListener("mouseleave", onMouseLeave);
      container.removeEventListener("keyup", onCursorOrScroll);
      container.removeEventListener("mouseup", onCursorOrScroll);
      container.removeEventListener("focusin", onCursorOrScroll);
      container.removeEventListener("scroll", onCursorOrScroll, true);
      window.removeEventListener("resize", onCursorOrScroll);
    };
  }, [computePositionForLine, containerRef, enabled, suppressed, syncToActiveEmptyLine, viewRef]);

  if (!enabled || suppressed || !pos) return null;

  return (
    <button
      type="button"
      data-testid="markdown-line-plus"
      aria-label={t("editorExtra.quickInsert")}
      title={t("editorExtra.quickInsertTip")}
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
        pointerOnHandleRef.current = false;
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
