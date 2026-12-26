import React, { Suspense, createContext, useContext, useEffect, useRef, useState } from "react";
import { Node, mergeAttributes, nodeInputRule } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import type { NodeViewProps } from "@tiptap/react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ChevronDown, ChevronRight, ExternalLink, FileText, Link2, Loader2, Lock, Quote, Trash2 } from "lucide-react";
import { api, resolveAttachmentUrl } from "@/lib/api";
import { openInternalNoteLink } from "@/lib/blockNavigation";
import { formatAppDate, parseServerTime } from "@/lib/dateTime";
import { parseInternalNoteHref } from "@/lib/noteLinkSyntax";
import { useLazyNodeView } from "@/hooks/useLazyNodeView";
import MindMapEmbedCard, { parseMindMapEmbedHref } from "@/components/MindMapEmbedCard";
import { SilentErrorBoundary } from "@/components/SilentChunkBoundary";

// A stable reference to an independent mind map is stored in the same atom infrastructure as
// existing note blocks. No mindmap JSON is copied into the note, and deleting the atom is safe.
// `note:<uuid>` without `#blk:` is a whole-note summary card.
const EMBED_RE = /!\[\[((?:note:[0-9a-f-]{36}(?:#blk:[A-Za-z0-9_-]+)?|mindmap:[0-9a-f-]{36}))\]\]\s$/i;
const NOTE_LINK_REL = "noopener noreferrer nofollow nowen-title-auto";
const MAX_EMBED_DEPTH = 2;

export const BlockEmbedDepthContext = createContext(0);

const LazyMarkdownPreview = React.lazy(() =>
  import("@/components/MarkdownPreview").then((mod) => ({ default: mod.MarkdownPreview })),
);

const EMBED_BLOCK_TYPE_LABELS: Record<string, string> = {
  heading: "section",
  paragraph: "paragraph",
  listItem: "listItem",
  taskItem: "taskItem",
  blockquote: "quote",
  codeBlock: "codeBlock",
  table: "table",
  mathBlock: "formula",
};

/** 整篇笔记的摘要卡片（不带 #blk:）。 */
function isNoteCardHref(href: string): boolean {
  const parsed = parseInternalNoteHref(href || "");
  return !!parsed && !parsed.blockId;
}

/** 附件封面走签名地址并请求缩略图；远程图片原样使用；其他来源不展示。 */
function noteCoverSrc(cover: unknown): string | null {
  if (typeof cover !== "string" || !cover) return null;
  if (/^\/api\/attachments\/[0-9a-f-]{36}$/i.test(cover)) return resolveAttachmentUrl(`${cover}?w=240`);
  return /^https?:\/\//i.test(cover) ? cover : null;
}

/** /blocks/resolve 返回的笔记摘要字段；移动端本地桥不带 coverImage。 */
interface NoteCardSummary {
  title?: string;
  notebookName?: string | null;
  updatedAt?: string;
  excerpt?: string;
  coverImage?: string | null;
}

function NoteSummaryCard({ href, note }: { href: string; note: NoteCardSummary | null | undefined }) {
  const { t } = useTranslation();
  const [coverFailed, setCoverFailed] = useState(false);
  const cover = coverFailed ? null : noteCoverSrc(note?.coverImage);
  const updated = formatAppDate(parseServerTime(note?.updatedAt));
  return (
    <button
      type="button"
      data-testid="note-summary-card"
      title={t("noteSummaryCard.open")}
      onClick={() => openInternalNoteLink(href)}
      className="flex w-full items-stretch gap-3 rounded-xl border border-app-border bg-app-surface p-3 text-left transition-colors hover:bg-app-hover/60"
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="line-clamp-1 text-sm font-semibold leading-6 text-tx-primary">
          {note?.title || t("noteSummaryCard.untitled")}
        </span>
        <span className="mt-1 line-clamp-3 text-xs leading-5 text-tx-secondary">
          {note?.excerpt || t("noteSummaryCard.noExcerpt")}
        </span>
        <span className="mt-auto flex min-w-0 items-center gap-1.5 pt-2 text-[11px] text-tx-tertiary">
          <FileText size={12} className="shrink-0" />
          {note?.notebookName && <span className="truncate">{note.notebookName}</span>}
          {note?.notebookName && updated && <span aria-hidden="true">·</span>}
          {updated && <span className="shrink-0">{t("noteSummaryCard.updatedAt", { time: updated })}</span>}
        </span>
      </span>
      {cover && (
        <img
          src={cover}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setCoverFailed(true)}
          className="h-[72px] w-24 shrink-0 self-center rounded-lg bg-app-hover object-cover"
        />
      )}
    </button>
  );
}

function BlockEmbedCard({ href, onResolved }: { href: string; onResolved?: (title: string | null) => void }) {
  const { t } = useTranslation();
  const embedDepth = useContext(BlockEmbedDepthContext);
  const noteCard = isNoteCardHref(href);
  const [collapsed, setCollapsed] = useState(false);
  const [state, setState] = useState<{ loading: boolean; data: any; error: boolean }>({ loading: true, data: null, error: false });
  // onResolved 只用于回传标题，不参与重新加载。
  const onResolvedRef = useRef(onResolved);
  onResolvedRef.current = onResolved;
  const reachedMaxDepth = !noteCard && embedDepth >= MAX_EMBED_DEPTH;
  useEffect(() => {
    if (reachedMaxDepth) {
      setState({ loading: false, data: null, error: false });
      return;
    }
    let alive = true;
    setState({ loading: true, data: null, error: false });
    api.resolveNoteLink(href).then(
      (data) => {
        if (!alive) return;
        setState({ loading: false, data, error: noteCard ? !data?.note : !data?.block });
        onResolvedRef.current?.(data?.note?.title || null);
      },
      () => alive && setState({ loading: false, data: null, error: true }),
    );
    return () => { alive = false; };
  }, [href, noteCard, reachedMaxDepth]);
  if (noteCard) {
    if (state.loading) {
      return (
        <div role="status" className="flex h-[92px] items-center gap-2 rounded-xl border border-app-border bg-app-hover/30 p-3 text-xs text-tx-tertiary">
          <Loader2 size={14} className="animate-spin" />{t("noteSummaryCard.loading")}
        </div>
      );
    }
    if (state.error) {
      return <div className="flex items-center gap-2 rounded-xl border border-app-border p-3 text-xs text-tx-tertiary"><AlertTriangle size={14} />{t("noteSummaryCard.unavailable")}</div>;
    }
    return <NoteSummaryCard href={href} note={state.data.note} />;
  }
  if (reachedMaxDepth) {
    return (
      <button
        type="button"
        data-testid="block-embed-depth-limit"
        onClick={() => openInternalNoteLink(href)}
        className="flex w-full items-center gap-2 rounded-lg border border-dashed border-app-border bg-app-hover/30 px-3 py-2 text-left text-xs text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary"
      >
        <ExternalLink size={13} className="shrink-0" />
        <span>{t("editorExtra.embedDepth")}</span>
      </button>
    );
  }
  if (state.loading) return <div className="flex items-center gap-2 rounded-r-xl border-l-[3px] border-accent-primary/40 bg-app-hover/25 p-3 text-xs text-tx-tertiary"><Loader2 size={14} className="animate-spin" />{t("editorExtra.embedLoading")}</div>;
  if (state.error || !state.data?.block) return <div className="flex items-center gap-2 rounded-r-xl border-l-[3px] border-amber-500/60 bg-amber-500/5 p-3 text-xs text-amber-600 dark:text-amber-400"><AlertTriangle size={14} />{t("editorExtra.embedMissing")}</div>;

  const embed = state.data.embed as
    | { markdown?: string; scope?: "block" | "section"; headingLevel?: number; truncated?: boolean; isEncrypted?: boolean }
    | undefined;
  const scopeLabel = embed?.scope === "section"
    ? t("editorExtra.section")
    : (EMBED_BLOCK_TYPE_LABELS[state.data.block.blockType] ? t(`editorExtra.${EMBED_BLOCK_TYPE_LABELS[state.data.block.blockType]}`) : state.data.block.blockType);
  const richMarkdown = !embed?.isEncrypted && typeof embed?.markdown === "string" && embed.markdown.trim().length > 0
    ? embed.markdown
    : null;
  const plainBlock = (
    <div className="whitespace-pre-wrap text-sm leading-6 text-tx-primary">
      {state.data.block.plainText || t("editorExtra.emptyBlock")}
    </div>
  );

  return (
    <div
      data-testid="block-embed-card"
      data-embed-scope={embed?.scope || "block"}
      className="group/embed relative overflow-hidden rounded-r-xl border border-app-border/80 border-l-[3px] border-l-accent-primary/70 bg-app-surface/70 transition-colors hover:border-app-border"
    >
      <div className="flex items-center gap-1.5 border-b border-app-border/50 bg-app-hover/35 px-3 py-1.5 text-xs text-tx-tertiary">
        <button
          type="button"
          data-testid="block-embed-toggle"
          onClick={(e) => { e.stopPropagation(); setCollapsed((v) => !v); }}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary"
          title={collapsed ? t("editorExtra.expandEmbed") : t("editorExtra.collapseEmbed")}
          aria-label={collapsed ? t("editorExtra.expandEmbed") : t("editorExtra.collapseEmbed")}
        >
          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
        </button>
        <Quote size={12} className="shrink-0 text-accent-primary/80" />
        <span className="min-w-0 flex-1 truncate font-medium text-tx-secondary">
          {state.data.note?.title || t("noteSummaryCard.untitled")}
        </span>
        <span className="shrink-0 rounded bg-app-hover px-1.5 py-0.5 text-[10px] text-tx-tertiary">
          {scopeLabel}
        </span>
        <button
          type="button"
          data-testid="block-embed-open-source"
          onClick={(e) => { e.stopPropagation(); openInternalNoteLink(href); }}
          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-tx-tertiary transition-colors hover:bg-app-hover hover:text-accent-primary"
          title={t("editorExtra.jumpSource")}
          aria-label={t("editorExtra.jumpSource")}
        >
          <ExternalLink size={12} />
          <span className="hidden sm:inline">{t("editorExtra.openSource")}</span>
        </button>
      </div>

      {!collapsed && (
        <div className="select-text px-3.5 py-2.5">
          {embed?.isEncrypted ? (
            <div className="flex items-center gap-2 py-1 text-xs text-tx-tertiary">
              <Lock size={13} className="shrink-0 text-amber-500" />
              <span>{t("editorExtra.encryptedEmbed")}</span>
            </div>
          ) : richMarkdown ? (
            <BlockEmbedDepthContext.Provider value={embedDepth + 1}>
              {/* 排版用的文件下载不了时留着纯文字，不能连带换掉整个编辑器。 */}
              <SilentErrorBoundary module="block-embed" fallback={plainBlock}>
                <Suspense fallback={plainBlock}>
                  <LazyMarkdownPreview
                    markdown={richMarkdown}
                    noteId={state.data.note?.id}
                    compact
                    className="nowen-embed-md text-sm"
                  />
                </Suspense>
              </SilentErrorBoundary>
            </BlockEmbedDepthContext.Provider>
          ) : plainBlock}
          {embed?.truncated && (
            <div className="mt-2 border-t border-app-border/40 pt-1.5 text-[11px] text-tx-tertiary">
              {t("editorExtra.truncatedEmbed")}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 编辑态下摘要卡片的操作：转为行内笔记链接、删除卡片（拖拽由全局块拖拽柄提供）。 */
type NoteCardActionsProps = Pick<NodeViewProps, "editor" | "getPos" | "deleteNode"> & { href: string; title: string | null };

function NoteCardActions({ editor, getPos, deleteNode, href, title }: NoteCardActionsProps) {
  const { t } = useTranslation();
  const keepSelection = (event: React.MouseEvent) => { event.preventDefault(); event.stopPropagation(); };
  const convertToLink = (event: React.MouseEvent) => {
    keepSelection(event);
    const pos = getPos();
    if (typeof pos !== "number") return;
    const current = editor.state.doc.nodeAt(pos);
    if (!current || current.type.name !== "blockEmbed") return;
    editor.chain().focus().insertContentAt({ from: pos, to: pos + current.nodeSize }, {
      type: "paragraph",
      content: [{
        type: "text",
        text: title || t("noteSummaryCard.exportLabel"),
        marks: [{ type: "link", attrs: { href, target: "_blank", rel: NOTE_LINK_REL } }],
      }],
    }).run();
  };
  const remove = (event: React.MouseEvent) => {
    keepSelection(event);
    deleteNode();
  };
  const buttonClass = "inline-flex h-7 w-7 items-center justify-center rounded-md text-tx-secondary hover:bg-app-hover hover:text-tx-primary";
  return (
    <div
      contentEditable={false}
      onMouseDown={keepSelection}
      className="absolute right-2 top-2 z-10 hidden items-center gap-0.5 rounded-lg border border-app-border bg-app-elevated/95 p-0.5 shadow-sm group-hover:flex group-focus-within:flex group-data-[selected=true]:flex"
    >
      <button type="button" className={buttonClass} title={t("noteSummaryCard.convertToLink")} aria-label={t("noteSummaryCard.convertToLink")} onClick={convertToLink}>
        <Link2 size={14} />
      </button>
      <button type="button" className={buttonClass} title={t("noteSummaryCard.remove")} aria-label={t("noteSummaryCard.remove")} onClick={remove}>
        <Trash2 size={14} />
      </button>
    </div>
  );
}

function BlockEmbedNodeView({ node, selected, editor, getPos, deleteNode }: NodeViewProps) {
  const { t } = useTranslation();
  const {
    lazyEnabled,
    requiresInteraction,
    shouldRenderHeavyContent,
    observeRef,
    requestRender,
  } = useLazyNodeView<HTMLDivElement>({
    forceMount: selected,
    rootMargin: "1000px 0px",
    manualInLightweight: true,
  });
  const href = node.attrs.href || "";
  const mindMapId = parseMindMapEmbedHref(href);
  const noteCard = !mindMapId && isNoteCardHref(href);
  const [title, setTitle] = useState<string | null>(null);
  return (
    <NodeViewWrapper
      ref={observeRef}
      className={noteCard ? "group relative my-3" : "my-3"}
      data-nowen-block-embed={href}
      data-selected={selected ? "true" : undefined}
      data-block-embed-runtime-state={shouldRenderHeavyContent ? "mounted" : "deferred"}
      style={{
        minHeight: shouldRenderHeavyContent ? undefined : 96,
        contentVisibility: lazyEnabled ? "auto" : undefined,
        containIntrinsicSize: lazyEnabled ? "auto 120px" : undefined,
      }}
    >
      {shouldRenderHeavyContent ? (mindMapId
        ? <MindMapEmbedCard href={`mindmap:${mindMapId}`} />
        : <BlockEmbedCard href={href} onResolved={noteCard ? setTitle : undefined} />
      ) : (
        <button
          type="button"
          contentEditable={false}
          onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
          onClick={(event) => { event.preventDefault(); event.stopPropagation(); requestRender(); }}
          className="flex min-h-24 w-full flex-col items-center justify-center gap-1 rounded-xl border border-app-border bg-app-hover/30 p-3 text-xs text-tx-tertiary"
        >
          <span>{mindMapId ? t("editorExtra.deferredMindMap") : t("editorExtra.deferredBlock")}</span>
          <span>{requiresInteraction ? t("editorExtra.loadPreview") : t("editorExtra.loadOnScroll")}</span>
        </button>
      )}
      {noteCard && editor?.isEditable && (
        <NoteCardActions editor={editor} getPos={getPos} deleteNode={deleteNode} href={href} title={title} />
      )}
    </NodeViewWrapper>
  );
}

export const BlockEmbedExtension = Node.create({
  name: "blockEmbed",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return { href: { default: "" } };
  },
  parseHTML() {
    return [{ tag: "div[data-nowen-block-embed]", getAttrs: (node) => ({ href: (node as HTMLElement).getAttribute("data-nowen-block-embed") || "" }) }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-nowen-block-embed": HTMLAttributes.href }), parseMindMapEmbedHref(HTMLAttributes.href || "") ? "思维导图" : "引用块"];
  },
  addNodeView() { return ReactNodeViewRenderer(BlockEmbedNodeView); },
  addInputRules() {
    return [nodeInputRule({ find: EMBED_RE, type: this.type, getAttributes: (match) => ({ href: match[1] }) })];
  },
});

export { BlockEmbedCard };
