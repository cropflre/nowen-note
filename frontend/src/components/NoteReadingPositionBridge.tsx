import React, { useEffect, useRef } from "react";
import { getServerUrl } from "@/lib/api";
import {
  noteReadingPositionKey,
  readNoteReadingPosition,
  resolveNoteReadingScrollTop,
  saveNoteReadingPosition,
} from "@/lib/noteReadingPosition";
import { hasActiveSearchLocate } from "@/lib/searchLocate";

type ReadingMode = "richtext" | "markdown" | "html";

function findReadingScroller(root: HTMLElement, mode: ReadingMode): HTMLElement | null {
  if (mode === "richtext") {
    return root.querySelector<HTMLElement>('[data-note-reading-scroll="richtext"]');
  }
  if (mode === "markdown") {
    // 非分屏模式下标题与正文共用外层统一滚动容器；分屏或独立滚动场景回退到各自子视口。
    const unified = root.querySelector<HTMLElement>('[data-markdown-scroll-container="true"]');
    const preview = root.querySelector<HTMLElement>(".nowen-md-preview");
    const source = root.querySelector<HTMLElement>(".cm-scroller");
    const visible = (el: HTMLElement | null): el is HTMLElement =>
      !!el && el.getClientRects().length > 0 && el.clientHeight > 0;
    if (visible(unified) && (!visible(source) || unified.scrollHeight > unified.clientHeight + 2)) {
      return unified;
    }
    return visible(preview) && !visible(source) ? preview : visible(source) ? source : visible(preview) ? preview : null;
  }
  return root.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]');
}

/**
 * Invisible companion of the note editor. The editor's scroll container is
 * mounted asynchronously (CodeMirror/Tiptap), so we resolve it after commit.
 */
export default function NoteReadingPositionBridge({
  noteId,
  userId,
  mode,
  paused = false,
}: {
  noteId: string;
  userId: string;
  mode: ReadingMode;
  paused?: boolean;
}) {
  const marker = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (paused) return;
    const host = marker.current?.closest<HTMLElement>("[data-note-id]");
    if (!host || !noteId || !userId) return;

    const key = noteReadingPositionKey(getServerUrl(), userId, noteId, mode);
    const saved = readNoteReadingPosition(key);
    let current: HTMLElement | null = null;
    let restored = !saved;
    let userInteracted = false;
    let cancelled = false;
    let raf = 0;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    let pendingTop = saved?.top ?? 0;

    const capturePosition = () => {
      if (!current || !restored || !userInteracted) return;
      pendingTop = current.scrollTop;
      saveNoteReadingPosition(key, pendingTop, current.scrollHeight, current.clientHeight);
    };
    const onScroll = (event: Event) => {
      // The rich-text/Markdown viewport can remount on collaboration,
      // presentation changes and mobile preview switches.
      const observed = findReadingScroller(host, mode);
      if (observed && observed !== current) {
        current = observed;
        restored = true;
      }
      if (event.target !== current || !restored) return;
      userInteracted = true;
      pendingTop = current!.scrollTop;
      if (flushTimer !== null) clearTimeout(flushTimer);
      flushTimer = setTimeout(() => { flushTimer = null; capturePosition(); }, 250);
    };
    const onIntent = (event: Event) => {
      if (current && event.target instanceof Node && current.contains(event.target)) {
        // A deliberate gesture beats the stored position.
        userInteracted = true;
        restored = true;
      }
    };
    const tick = () => {
      if (cancelled) return;
      const next = findReadingScroller(host, mode);
      if (next && next !== current) {
        current = next;
        if (!userInteracted && saved) restored = false;
      }
      if (current && !restored && saved) {
        if (hasActiveSearchLocate(noteId)) {
          restored = true;
          return;
        }
        const max = Math.max(0, current.scrollHeight - current.clientHeight);
        // Wait for editor content to mount, instead of saving the skeleton's
        // initial scrollTop=0 as a genuine reading position.
        if (max >= Math.min(saved.top, 4) || attempts >= 120) {
          current.scrollTop = resolveNoteReadingScrollTop(saved, current.scrollHeight, current.clientHeight);
          restored = true;
        }
      }
      attempts += 1;
      // New notes without a bookmark also need the asynchronously mounted
      // CodeMirror/Tiptap scroller to be discovered before capturing scrolls.
      if ((!current || !restored) && attempts < 121) raf = requestAnimationFrame(tick);
    };

    // scroll does not bubble; capture is necessary and restricted to its owner.
    host.addEventListener("scroll", onScroll, true);
    host.addEventListener("wheel", onIntent, { passive: true, capture: true });
    host.addEventListener("touchstart", onIntent, { passive: true, capture: true });
    host.addEventListener("pointerdown", onIntent, true);
    raf = requestAnimationFrame(tick);

    const onPageHide = () => capturePosition();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      if (flushTimer !== null) clearTimeout(flushTimer);
      capturePosition();
      window.removeEventListener("pagehide", onPageHide);
      host.removeEventListener("scroll", onScroll, true);
      host.removeEventListener("wheel", onIntent, true);
      host.removeEventListener("touchstart", onIntent, true);
      host.removeEventListener("pointerdown", onIntent, true);
    };
  }, [noteId, userId, mode, paused]);

  return <span ref={marker} hidden aria-hidden="true" data-note-reading-position-bridge="" />;
}
