import { useTranslation } from "react-i18next";
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, FileText, Loader2, Quote, ExternalLink } from "lucide-react";
import { api } from "@/lib/api";
import { openInternalNoteLink } from "@/lib/blockNavigation";

export interface ResolvedNoteLink {
  note: {
    id: string;
    title: string;
    notebookId: string;
    notebookName: string | null;
    version: number;
    updatedAt: string;
    excerpt: string;
    contentFormat: string;
  };
  block: null | {
    blockId: string;
    blockType: string;
    plainText: string;
  };
}

type ResolvedNoteLinkState = {
  loading: boolean;
  data: ResolvedNoteLink | null;
  error: boolean;
};

function useResolvedNoteLink(href: string | null): ResolvedNoteLinkState {
  const [state, setState] = useState<ResolvedNoteLinkState>({
    loading: false, data: null, error: false,
  });
  useEffect(() => {
    let alive = true;
    if (!href) {
      setState({ loading: false, data: null, error: false });
      return;
    }
    setState({ loading: true, data: null, error: false });
    api.resolveNoteLink(href).then(
      (data) => alive && setState({ loading: false, data, error: false }),
      () => alive && setState({ loading: false, data: null, error: true }),
    );
    return () => { alive = false; };
  }, [href]);
  return state;
}

export function NoteLinkPreviewCard({
  href,
  compact = false,
  resolvedState,
}: {
  href: string;
  compact?: boolean;
  resolvedState?: ResolvedNoteLinkState;
}) {
  const { t } = useTranslation();
  const fetchedState = useResolvedNoteLink(resolvedState ? null : href);
  const state = resolvedState ?? fetchedState;
  if (state.loading) return <div className="flex items-center gap-2 p-3 text-xs text-tx-tertiary"><Loader2 size={14} className="animate-spin" />{t("editorExtra.linkLoading")}</div>;
  if (state.error || !state.data) {
    return <div className="flex items-center gap-2 p-3 text-xs text-amber-600 dark:text-amber-300"><AlertTriangle size={14} />{t("editorExtra.linkMissing")}</div>;
  }
  const { note, block } = state.data;
  return (
    <button type="button" onClick={() => openInternalNoteLink(href)} className="block w-full text-left">
      <div className="flex items-start gap-2 p-3">
        <FileText size={15} className="mt-0.5 shrink-0 text-accent-primary" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <strong className="truncate text-sm text-tx-primary">{note.title || t("editorExtra.untitledNote")}</strong>
            <ExternalLink size={11} className="shrink-0 text-tx-tertiary" />
          </div>
          <div className="mt-0.5 text-[11px] text-tx-tertiary">{note.notebookName || t("editorExtra.unknownNotebook")}</div>
          {block ? (
            <div className="mt-2 rounded-md bg-app-hover px-2.5 py-2">
              <div className="mb-1 flex items-center gap-1 text-[10px] uppercase text-tx-tertiary"><Quote size={10} />{block.blockType}</div>
              <p className={compact ? "line-clamp-2 text-xs text-tx-secondary" : "line-clamp-3 text-xs leading-5 text-tx-secondary"}>{block.plainText || t("editorExtra.emptyBlock")}</p>
            </div>
          ) : note.excerpt ? (
            <p className="mt-2 line-clamp-3 text-xs leading-5 text-tx-secondary">{note.excerpt}</p>
          ) : null}
        </div>
      </div>
    </button>
  );
}

export function NoteLinkHoverPreview({ root }: { root: HTMLElement | null }) {
  const [hover, setHover] = useState<{ href: string; top: number; left: number } | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!root) return;
    const open = (event: MouseEvent) => {
      const anchor = (event.target as HTMLElement | null)?.closest?.('a[href^="note:"]') as HTMLAnchorElement | null;
      if (!anchor) return;
      if (closeTimer.current) clearTimeout(closeTimer.current);
      const rect = anchor.getBoundingClientRect();
      const width = 320;
      setHover({
        href: anchor.getAttribute("href") || "",
        top: Math.min(rect.bottom + 8, window.innerHeight - 220),
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      });
    };
    const close = (event: MouseEvent) => {
      const anchor = (event.target as HTMLElement | null)?.closest?.('a[href^="note:"]');
      if (!anchor) return;
      closeTimer.current = setTimeout(() => setHover(null), 160);
    };
    root.addEventListener("mouseover", open);
    root.addEventListener("mouseout", close);
    return () => {
      root.removeEventListener("mouseover", open);
      root.removeEventListener("mouseout", close);
      if (closeTimer.current) clearTimeout(closeTimer.current);
    };
  }, [root]);
  if (!hover) return null;
  return createPortal(
    <div
      className="fixed z-[120] w-80 overflow-hidden rounded-xl border border-app-border bg-app-elevated shadow-2xl"
      style={{ top: hover.top, left: hover.left }}
      onMouseEnter={() => closeTimer.current && clearTimeout(closeTimer.current)}
      onMouseLeave={() => setHover(null)}
    >
      <NoteLinkPreviewCard href={hover.href} />
    </div>,
    document.body,
  );
}

export function NoteLinkPreviewAnchor({
  href,
  titleMode,
  children,
}: {
  href: string;
  titleMode?: "auto" | "alias";
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const state = useResolvedNoteLink(href);
  const [hoverPos, setHoverPos] = useState<{ top: number; left: number } | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const closeNow = () => {
    cancelClose();
    setHoverPos(null);
  };

  const openHover = (event: React.SyntheticEvent<HTMLAnchorElement>) => {
    cancelClose();
    const rect = event.currentTarget.getBoundingClientRect();
    const width = 320;
    setHoverPos({
      top: Math.min(rect.bottom + 8, Math.max(8, window.innerHeight - 220)),
      left: Math.max(8, Math.min(rect.left, Math.max(8, window.innerWidth - width - 8))),
    });
  };

  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      setHoverPos(null);
    }, 160);
  };

  useEffect(() => {
    setHoverPos(null);
  }, [href]);

  useEffect(() => () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  }, []);

  const label = titleMode === "auto" && state.data
    ? state.data.block
      ? `${state.data.note.title} > ${state.data.block.plainText.slice(0, 48)}`
      : state.data.note.title
    : children;
  const invalid = state.error;
  return (
    <>
      <a
        href={href}
        onClick={(event) => {
          event.preventDefault();
          closeNow();
          openInternalNoteLink(href);
        }}
        onMouseEnter={openHover}
        onMouseLeave={scheduleClose}
        onFocus={openHover}
        onBlur={scheduleClose}
        className={invalid ? "text-amber-600 underline decoration-dotted" : "text-accent-primary underline-offset-2 hover:underline"}
        title={invalid ? t("editorExtra.linkMissing") : undefined}
      >
        {state.loading && titleMode === "auto" ? t("editorExtra.loading") : label}
      </a>
      {hoverPos && typeof document !== "undefined"
        ? createPortal(
            <div
              className="fixed z-[120] w-80 overflow-hidden rounded-xl border border-app-border bg-app-elevated shadow-2xl"
              style={{ top: hoverPos.top, left: hoverPos.left }}
              onMouseEnter={cancelClose}
              onMouseLeave={closeNow}
            >
              <NoteLinkPreviewCard href={href} compact resolvedState={state} />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

export { parseInternalNoteHref } from "@/lib/noteLinkSyntax";
