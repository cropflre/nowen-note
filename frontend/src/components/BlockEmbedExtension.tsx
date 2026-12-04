import React, { useEffect, useRef, useState } from "react";
import { Node, mergeAttributes, nodeInputRule } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import type { NodeViewProps } from "@tiptap/react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, FileText, Link2, Loader2, Quote, Trash2 } from "lucide-react";
import { api, resolveAttachmentUrl } from "@/lib/api";
import { openInternalNoteLink } from "@/lib/blockNavigation";
import { formatAppDate, parseServerTime } from "@/lib/dateTime";
import { parseInternalNoteHref } from "@/lib/noteLinkSyntax";
import { useLazyNodeView } from "@/hooks/useLazyNodeView";
import MindMapEmbedCard, { parseMindMapEmbedHref } from "@/components/MindMapEmbedCard";

// A stable reference to an independent mind map is stored in the same atom infrastructure as
// existing note blocks. No mindmap JSON is copied into the note, and deleting the atom is safe.
// `note:<uuid>` without `#blk:` is a whole-note summary card.
const EMBED_RE = /!\[\[((?:note:[0-9a-f-]{36}(?:#blk:[A-Za-z0-9_-]+)?|mindmap:[0-9a-f-]{36}))\]\]\s$/i;
const NOTE_LINK_REL = "noopener noreferrer nofollow nowen-title-auto";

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
  const noteCard = isNoteCardHref(href);
  const [state, setState] = useState<{ loading: boolean; data: any; error: boolean }>({ loading: true, data: null, error: false });
  // onResolved 只用于回传标题，不参与重新加载。
  const onResolvedRef = useRef(onResolved);
  onResolvedRef.current = onResolved;
  useEffect(() => {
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
  }, [href, noteCard]);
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
  if (state.loading) return <div className="flex items-center gap-2 p-3 text-xs text-tx-tertiary"><Loader2 size={14} className="animate-spin" />加载嵌入块…</div>;
  if (state.error || !state.data?.block) return <div className="flex items-center gap-2 p-3 text-xs text-amber-600"><AlertTriangle size={14} />源块已删除或无权访问</div>;
  return (
    <button type="button" onClick={() => openInternalNoteLink(href)} className="block w-full rounded-xl border border-app-border bg-app-surface p-3 text-left hover:bg-app-hover/60">
      <div className="mb-2 flex items-center gap-2 text-xs text-tx-tertiary"><Quote size={13} />{state.data.note.title} · {state.data.block.blockType}</div>
      <div className="whitespace-pre-wrap text-sm leading-6 text-tx-primary">{state.data.block.plainText || "空块"}</div>
    </button>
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
          <span>嵌入{mindMapId ? "思维导图" : "块"}暂未加载</span>
          <span>{requiresInteraction ? "点击加载预览" : "滚动到附近后自动加载"}</span>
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
