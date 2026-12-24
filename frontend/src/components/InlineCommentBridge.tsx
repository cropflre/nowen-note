import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { EditorView } from "@codemirror/view";
import { formatAppDateTime, parseServerTime } from "@/lib/dateTime";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Loader2,
  MessageCircle,
  MessageSquarePlus,
  Quote,
  Reply,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import { api } from "@/lib/api";
import { COMMENTS_CHANGED_EVENT } from "@/lib/noteCommentNavigation";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import type { Note, ShareComment, User } from "@/types";
import {
  buildTextCommentAnchor,
  compactAnchorQuote,
  parseTextCommentAnchor,
  resolveTextCommentAnchor,
  serializeTextCommentAnchor,
  type InlineCommentEditor,
  type TextCommentAnchor,
} from "@/lib/inlineCommentAnchor";
import {
  CLOSE_INLINE_COMMENT_PANEL_EVENT,
  OPEN_INLINE_COMMENT_PANEL_EVENT,
  type OpenInlineCommentPanelDetail,
} from "@/lib/inlineCommentEvents";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { revealFoldedContent } from "@/components/extensions/HeadingFoldExtension";
import { useVisibleViewport } from "@/hooks/useVisibleViewport";

type SelectionDraft = {
  note: Note;
  anchor: TextCommentAnchor;
  top: number;
  left: number;
};

type EditorDocument = {
  editor: InlineCommentEditor;
  root: HTMLElement;
  ownerDocument: Document;
  iframe?: HTMLIFrameElement;
  noteId?: string;
  text: string;
  view?: EditorView;
};

const SURFACE_READY_EVENT = "nowen:inline-comment-surface-ready";
const SURFACE_SELECTOR = '.ProseMirror, .cm-content, [data-inline-comment-surface="html"], [data-inline-comment-surface="markdown-preview"]';
const IFRAME_SELECTOR = 'iframe[data-inline-comment-iframe="html"]';
const IFRAME_HIGHLIGHT_STYLE_ATTR = "data-nowen-inline-comment-style";
const IFRAME_HIGHLIGHT_CSS = `
::highlight(nowen-comment-anchor) {
  background-color: rgba(250, 204, 21, 0.24);
  text-decoration-line: underline;
  text-decoration-color: rgba(234, 179, 8, 0.74);
  text-decoration-thickness: 2px;
  text-underline-offset: 3px;
}
::highlight(nowen-comment-active) {
  background-color: rgba(251, 146, 60, 0.34);
  text-decoration-line: underline;
  text-decoration-color: #f97316;
  text-decoration-thickness: 2px;
  text-underline-offset: 3px;
}
`;

const TRACKING_PATCH = Symbol.for("nowen.inline-comments.api-tracking");
const COMMENT_HIGHLIGHT = "nowen-comment-anchor";
const ACTIVE_COMMENT_HIGHLIGHT = "nowen-comment-active";
const noteCache = new Map<string, Note>();
const noteListeners = new Set<(note: Note) => void>();
let latestTrackedNote: Note | null = null;

function publishTrackedNote(note: Note | null | undefined): void {
  if (!note?.id) return;
  noteCache.set(note.id, note);
  latestTrackedNote = note;
  noteListeners.forEach((listener) => listener(note));
}

function installNoteApiTracking(): void {
  const mutableApi = api as any;
  if (mutableApi[TRACKING_PATCH]) return;
  mutableApi[TRACKING_PATCH] = true;

  const originalGetNote = mutableApi.getNote?.bind(mutableApi);
  if (originalGetNote) {
    mutableApi.getNote = async (...args: unknown[]) => {
      const note = await originalGetNote(...args);
      publishTrackedNote(note);
      return note;
    };
  }

  const originalCreateNote = mutableApi.createNote?.bind(mutableApi);
  if (originalCreateNote) {
    mutableApi.createNote = async (...args: unknown[]) => {
      const note = await originalCreateNote(...args);
      publishTrackedNote(note);
      return note;
    };
  }

  const originalUpdateNote = mutableApi.updateNote?.bind(mutableApi);
  if (originalUpdateNote) {
    mutableApi.updateNote = async (...args: unknown[]) => {
      const note = await originalUpdateNote(...args);
      if (note?.id) {
        noteCache.set(note.id, note);
        if (latestTrackedNote?.id === note.id) publishTrackedNote(note);
      }
      return note;
    };
  }
}

function subscribeTrackedNote(listener: (note: Note) => void): () => void {
  noteListeners.add(listener);
  if (latestTrackedNote) listener(latestTrackedNote);
  return () => noteListeners.delete(listener);
}

function canCommentOnNote(note: Note | null): boolean {
  if (!note) return false;
  return note.permission == null
    || note.permission === "comment"
    || note.permission === "write"
    || note.permission === "manage";
}

function canManageComments(note: Note | null): boolean {
  return !!note && (note.permission == null || note.permission === "manage");
}

function noteMatchesEditor(note: Note, editor: InlineCommentEditor): boolean {
  if (editor === "markdown" || editor === "markdown-preview") {
    return note.contentFormat === "markdown";
  }
  if (editor === "html") {
    return note.contentFormat === "html" || note.contentFormat !== "plaintext";
  }
  return note.contentFormat !== "markdown" && note.contentFormat !== "html";
}

function noteTextForEditor(note: Note, editor: InlineCommentEditor): string {
  if (editor === "markdown") return note.content || "";
  return note.contentText || note.content || "";
}

function chooseNoteForSelection(
  anchor: TextCommentAnchor,
  documentText: string,
  explicitNoteId?: string,
): Note | null {
  if (explicitNoteId) {
    const direct = noteCache.get(explicitNoteId)
      || (latestTrackedNote?.id === explicitNoteId ? latestTrackedNote : null);
    if (direct) return direct;
  }
  const candidates = Array.from(noteCache.values()).filter((note) => noteMatchesEditor(note, anchor.editor));
  if (latestTrackedNote && !candidates.some((note) => note.id === latestTrackedNote?.id)) {
    candidates.push(latestTrackedNote);
  }
  if (candidates.length === 0) return latestTrackedNote;

  const scored = candidates.map((note) => {
    const noteText = noteTextForEditor(note, anchor.editor);
    let score = 0;
    if (note.id === latestTrackedNote?.id) score += 8;
    if (noteText.includes(anchor.quote)) score += 30;
    if (noteText.length && documentText.length) {
      const ratio = Math.min(noteText.length, documentText.length) / Math.max(noteText.length, documentText.length);
      score += ratio * 6;
    }
    return { note, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.note || latestTrackedNote;
}

function isElementVisible(element: HTMLElement): boolean {
  if (element.closest(".hidden")) return false;
  let current: HTMLElement | null = element;
  while (current) {
    if (current.style?.display === "none" || current.hidden) return false;
    current = current.parentElement;
  }
  return true;
}

function getCommentIframes(): HTMLIFrameElement[] {
  return Array.from(document.querySelectorAll<HTMLIFrameElement>(IFRAME_SELECTOR));
}

function getIframeDocument(iframe: HTMLIFrameElement): Document | null {
  try {
    const doc = iframe.contentDocument;
    if (!doc?.body) return null;
    return doc;
  } catch {
    return null;
  }
}

function ensureIframeHighlightStyle(doc: Document): void {
  try {
    if (doc.querySelector(`style[${IFRAME_HIGHLIGHT_STYLE_ATTR}]`)) return;
    const style = doc.createElement("style");
    style.setAttribute(IFRAME_HIGHLIGHT_STYLE_ATTR, "1");
    style.textContent = IFRAME_HIGHLIGHT_CSS;
    (doc.head || doc.documentElement)?.appendChild(style);
  } catch {
    // 忽略无法注入样式的只读或跨域 iframe
  }
}

function findEditorRoot(target: Node | null, iframe?: HTMLIFrameElement): HTMLElement | null {
  if (!target) return null;
  if (iframe) {
    const doc = getIframeDocument(iframe);
    if (!doc?.body) return null;
    return doc.body.contains(target) ? doc.body : null;
  }
  const element = target instanceof Element ? target : target.parentElement;
  const root = element?.closest<HTMLElement>(SURFACE_SELECTOR) || null;
  if (!root || !isElementVisible(root)) return null;
  return root;
}

function getCodeMirrorView(root: HTMLElement): EditorView | null {
  try {
    return EditorView.findFromDOM(root);
  } catch {
    return null;
  }
}

function getEditorDocument(root: HTMLElement, iframe?: HTMLIFrameElement): EditorDocument | null {
  if (iframe) {
    const doc = getIframeDocument(iframe);
    if (!doc?.body) return null;
    return {
      editor: "html",
      root: doc.body,
      ownerDocument: doc,
      iframe,
      noteId: iframe.dataset.inlineCommentNoteId || undefined,
      text: doc.body.textContent || "",
    };
  }
  if (!isElementVisible(root)) return null;
  const surface = root.dataset.inlineCommentSurface;
  if (surface === "html" || surface === "markdown-preview") {
    return {
      editor: surface,
      root,
      ownerDocument: root.ownerDocument || document,
      noteId: root.dataset.inlineCommentNoteId || undefined,
      text: root.textContent || "",
    };
  }
  if (root.classList.contains("cm-content")) {
    const view = getCodeMirrorView(root);
    if (!view) return null;
    return {
      editor: "markdown",
      root,
      ownerDocument: root.ownerDocument || document,
      text: view.state.doc.toString(),
      view,
    };
  }
  return {
    editor: "tiptap",
    root,
    ownerDocument: root.ownerDocument || document,
    noteId: root.closest<HTMLElement>("[data-inline-comment-rich-text-root]")?.dataset.inlineCommentRichTextRoot || undefined,
    text: root.textContent || "",
  };
}

function getTextOffset(root: HTMLElement, container: Node, offset: number): number {
  try {
    const ownerDoc = root.ownerDocument || document;
    const range = ownerDoc.createRange();
    range.selectNodeContents(root);
    range.setEnd(container, offset);
    return range.toString().length;
  } catch {
    return 0;
  }
}

function createDomRange(root: HTMLElement, start: number, end: number): Range | null {
  const ownerDoc = root.ownerDocument || document;
  const walker = ownerDoc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  let consumed = 0;
  let startNode: Text | null = null;
  let endNode: Text | null = null;
  let startOffset = 0;
  let endOffset = 0;

  while (node) {
    const textNode = node as Text;
    const length = textNode.data.length;
    if (!startNode && start <= consumed + length) {
      startNode = textNode;
      startOffset = Math.max(0, Math.min(length, start - consumed));
    }
    if (end <= consumed + length) {
      endNode = textNode;
      endOffset = Math.max(0, Math.min(length, end - consumed));
      break;
    }
    consumed += length;
    node = walker.nextNode();
  }

  if (!startNode) return null;
  if (!endNode) {
    endNode = startNode;
    endOffset = startNode.data.length;
  }
  try {
    const range = ownerDoc.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    return range;
  } catch {
    return null;
  }
}

function readSelectionDraftFromDocument(doc: Document, iframe?: HTMLIFrameElement): SelectionDraft | null {
  const selection = iframe ? doc.defaultView?.getSelection() : window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const root = findEditorRoot(range.commonAncestorContainer, iframe);
  if (!root) return null;
  // 框选单元格是表格操作，由表格悬浮栏接管；批注按钮会压住相邻单元格。
  if (root.querySelector(".selectedCell")) return null;
  const documentInfo = getEditorDocument(root, iframe);
  if (!documentInfo) return null;

  let start = 0;
  let end = 0;
  if (documentInfo.editor === "markdown" && documentInfo.view) {
    const main = documentInfo.view.state.selection.main;
    start = main.from;
    end = main.to;
  } else {
    start = getTextOffset(root, range.startContainer, range.startOffset);
    end = getTextOffset(root, range.endContainer, range.endOffset);
  }
  if (end < start) [start, end] = [end, start];

  const anchor = buildTextCommentAnchor({
    editor: documentInfo.editor,
    documentText: documentInfo.text,
    start,
    end,
  });
  if (!anchor) return null;
  const note = chooseNoteForSelection(anchor, documentInfo.text, documentInfo.noteId);
  if (!note || !canCommentOnNote(note)) return null;

  const rect = range.getBoundingClientRect();
  if (!rect || (!rect.width && !rect.height)) return null;
  const iframeRect = iframe?.getBoundingClientRect();
  const viewportRight = (iframeRect ? iframeRect.left : 0) + rect.right;
  const viewportTop = (iframeRect ? iframeRect.top : 0) + rect.top;
  const left = Math.max(8, Math.min(window.innerWidth - 48, viewportRight + 8));
  const top = Math.max(8, Math.min(window.innerHeight - 48, viewportTop - 42));
  return { note, anchor, top, left };
}

function readSelectionDraft(): SelectionDraft | null {
  const mainDraft = readSelectionDraftFromDocument(document);
  if (mainDraft) return mainDraft;
  for (const iframe of getCommentIframes()) {
    const iframeDoc = getIframeDocument(iframe);
    if (!iframeDoc) continue;
    const draft = readSelectionDraftFromDocument(iframeDoc, iframe);
    if (draft) return draft;
  }
  return null;
}

function resolveAnchorInDocument(documentInfo: EditorDocument, anchor: TextCommentAnchor) {
  return resolveTextCommentAnchor(documentInfo.text, anchor);
}

function anchorMatchesSurface(anchorEditor: InlineCommentEditor, surfaceEditor: InlineCommentEditor): boolean {
  if (anchorEditor === surfaceEditor) return true;
  return (anchorEditor === "markdown" && surfaceEditor === "markdown-preview")
    || (anchorEditor === "markdown-preview" && surfaceEditor === "markdown");
}

function editorDocuments(editor?: InlineCommentEditor): EditorDocument[] {
  const docs: EditorDocument[] = [];
  for (const element of Array.from(document.querySelectorAll<HTMLElement>(SURFACE_SELECTOR))) {
    const info = getEditorDocument(element);
    if (info) docs.push(info);
  }
  for (const iframe of getCommentIframes()) {
    const iframeDoc = getIframeDocument(iframe);
    if (!iframeDoc?.body) continue;
    const info = getEditorDocument(iframeDoc.body, iframe);
    if (info) docs.push(info);
  }
  if (!editor) return docs;
  const exact = docs.filter((info) => info.editor === editor);
  const compatible = docs.filter((info) => info.editor !== editor && anchorMatchesSurface(editor, info.editor));
  return [...exact, ...compatible];
}

function clearHighlightsForWindow(win: Document["defaultView"] | undefined): void {
  const highlights = win?.CSS?.highlights;
  highlights?.delete?.(COMMENT_HIGHLIGHT);
  highlights?.delete?.(ACTIVE_COMMENT_HIGHLIGHT);
}

function clearCommentHighlights(): void {
  clearHighlightsForWindow(window);
  for (const iframe of getCommentIframes()) {
    clearHighlightsForWindow(getIframeDocument(iframe)?.defaultView);
  }
}

function renderCommentHighlights(comments: ShareComment[], activeCommentId: string | null): void {
  const grouped = new Map<Document, { normal: Range[]; active: Range[] }>();
  const ensureGroup = (doc: Document) => {
    let bucket = grouped.get(doc);
    if (!bucket) {
      bucket = { normal: [], active: [] };
      grouped.set(doc, bucket);
    }
    return bucket;
  };
  ensureGroup(document);
  for (const iframe of getCommentIframes()) {
    const iframeDoc = getIframeDocument(iframe);
    if (!iframeDoc) continue;
    ensureIframeHighlightStyle(iframeDoc);
    ensureGroup(iframeDoc);
  }

  const topLevel = comments.filter((comment) => !comment.parentId && !comment.isResolved);
  for (const comment of topLevel) {
    const anchor = parseTextCommentAnchor(comment.anchorData);
    if (!anchor) continue;
    for (const documentInfo of editorDocuments(anchor.editor)) {
      const resolved = resolveAnchorInDocument(documentInfo, anchor);
      if (!resolved) continue;
      let range: Range | null = null;
      if (documentInfo.editor === "markdown" && documentInfo.view) {
        try {
          const startDom = documentInfo.view.domAtPos(resolved.start);
          const endDom = documentInfo.view.domAtPos(resolved.end);
          range = documentInfo.ownerDocument.createRange();
          range.setStart(startDom.node, startDom.offset);
          range.setEnd(endDom.node, endDom.offset);
        } catch {
          range = null;
        }
      } else {
        range = createDomRange(documentInfo.root, resolved.start, resolved.end);
      }
      if (!range) continue;
      const bucket = ensureGroup(documentInfo.ownerDocument);
      (comment.id === activeCommentId ? bucket.active : bucket.normal).push(range);
    }
  }

  for (const [ownerDoc, bucket] of grouped.entries()) {
    const win = ownerDoc.defaultView || window;
    const highlights = win?.CSS?.highlights;
    const HighlightCtor = win?.Highlight;
    if (!highlights || !HighlightCtor) continue;
    highlights.delete(COMMENT_HIGHLIGHT);
    highlights.delete(ACTIVE_COMMENT_HIGHLIGHT);
    if (bucket.normal.length) highlights.set(COMMENT_HIGHLIGHT, new HighlightCtor(...bucket.normal));
    if (bucket.active.length) highlights.set(ACTIVE_COMMENT_HIGHLIGHT, new HighlightCtor(...bucket.active));
  }
}

function caretOffsetFromPoint(documentInfo: EditorDocument, x: number, y: number): number | null {
  if (documentInfo.editor === "markdown" && documentInfo.view) {
    try {
      return documentInfo.view.posAtCoords({ x, y });
    } catch {
      return null;
    }
  }

  const doc = documentInfo.ownerDocument as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  const caret = typeof doc.caretPositionFromPoint === "function"
    ? doc.caretPositionFromPoint(x, y)
    : typeof doc.caretRangeFromPoint === "function"
      ? doc.caretRangeFromPoint(x, y)
      : null;
  if (!caret) return null;
  const node = "offsetNode" in caret ? caret.offsetNode : caret.startContainer;
  const offset = "offset" in caret ? caret.offset : caret.startOffset;
  if (!node || !documentInfo.root.contains(node)) return null;
  return getTextOffset(documentInfo.root, node, offset);
}

function focusCommentAnchor(comment: ShareComment): boolean {
  const anchor = parseTextCommentAnchor(comment.anchorData);
  if (!anchor) return false;
  for (const documentInfo of editorDocuments(anchor.editor)) {
    const resolved = resolveAnchorInDocument(documentInfo, anchor);
    if (!resolved) continue;
    if (documentInfo.editor === "markdown" && documentInfo.view) {
      try {
        documentInfo.view.dispatch({
          selection: { anchor: resolved.start, head: resolved.end },
          effects: EditorView.scrollIntoView(resolved.start, { y: "center" }),
        });
        documentInfo.view.focus();
        return true;
      } catch {
        continue;
      }
    }
    const range = createDomRange(documentInfo.root, resolved.start, resolved.end);
    if (!range) continue;
    revealFoldedContent(range.startContainer);
    const selection = documentInfo.ownerDocument.defaultView?.getSelection() || window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const element = range.startContainer.parentElement;
    element?.scrollIntoView({ block: "center", behavior: "smooth" });
    return true;
  }
  return false;
}

function formatCommentTime(value: string, t: TFunction, language: string): string {
  const date = parseServerTime(value) ?? new Date();
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return t("editorExtra.justNow");
  if (seconds < 3600) return t("editorExtra.minutesAgo", { count: Math.floor(seconds / 60) });
  if (seconds < 86_400) return t("editorExtra.hoursAgo", { count: Math.floor(seconds / 3600) });
  return formatAppDateTime(date, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }, undefined, language);
}

function CommentThread({
  comment,
  replies,
  active,
  currentUser,
  canManage,
  onActivate,
  onReply,
  onDelete,
  onResolve,
}: {
  comment: ShareComment;
  replies: ShareComment[];
  active: boolean;
  currentUser: User | null;
  canManage: boolean;
  onActivate: (comment: ShareComment) => void;
  onReply: (comment: ShareComment) => void;
  onDelete: (comment: ShareComment) => void;
  onResolve: (comment: ShareComment) => void;
}) {
  const anchor = parseTextCommentAnchor(comment.anchorData);
  const { t, i18n } = useTranslation();
  const canDelete = canManage || (!!currentUser && comment.userId === currentUser.id);
  return (
    <article
      className={cn(
        "rounded-xl border bg-app-surface p-3 transition-colors",
        active ? "border-amber-400/70 shadow-sm" : "border-app-border",
        !!comment.isResolved && "opacity-60",
      )}
      data-comment-thread-id={comment.id}
    >
      {anchor && (
        <button
          type="button"
          onClick={() => onActivate(comment)}
          className="mb-2 flex w-full items-start gap-2 rounded-lg border-l-2 border-amber-400 bg-amber-400/8 px-2.5 py-2 text-left text-xs text-tx-secondary hover:bg-amber-400/12"
          title={anchor.quote}
        >
          <Quote size={13} className="mt-0.5 shrink-0 text-amber-500" />
          <span className="line-clamp-2 leading-5">{compactAnchorQuote(anchor, 140)}</span>
        </button>
      )}

      <div className="flex items-center gap-2">
        <div className={cn(
          "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold",
          comment.isGuest
            ? "bg-zinc-200 text-zinc-600 dark:bg-zinc-700 dark:text-zinc-200"
            : "bg-accent-primary/15 text-accent-primary",
        )}>
          {((comment.displayName || comment.username || "?")[0] || "?").toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-tx-primary">
            {comment.displayName || comment.username || t("editorExtra.anonymous")}
          </div>
          <div className="text-[10px] text-tx-tertiary">{formatCommentTime(comment.createdAt, t, i18n.resolvedLanguage || i18n.language)}</div>
        </div>
        <div className="flex items-center gap-0.5">
          {canManage && (
            <button
              type="button"
              onClick={() => onResolve(comment)}
              className="rounded-md p-1.5 text-tx-tertiary hover:bg-green-500/10 hover:text-green-500"
              title={comment.isResolved ? t("editorExtra.reopen") : t("editorExtra.resolve")}
            >
              {comment.isResolved ? <CheckCircle2 size={14} /> : <Circle size={14} />}
            </button>
          )}
          <button
            type="button"
            onClick={() => onReply(comment)}
            className="rounded-md p-1.5 text-tx-tertiary hover:bg-accent-primary/10 hover:text-accent-primary"
            title={t("editorExtra.reply")}
          >
            <Reply size={14} />
          </button>
          {canDelete && (
            <button
              type="button"
              onClick={() => onDelete(comment)}
              className="rounded-md p-1.5 text-tx-tertiary hover:bg-red-500/10 hover:text-red-500"
              title={t("editorExtra.delete")}
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </div>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-tx-secondary">{comment.content}</p>

      {replies.length > 0 && (
        <div className="mt-3 space-y-2 border-l-2 border-app-border pl-3">
          {replies.map((reply) => {
            const canDeleteReply = canManage || (!!currentUser && reply.userId === currentUser.id);
            return (
              <div key={reply.id} className="rounded-lg bg-app-hover/60 px-2.5 py-2">
                <div className="flex items-center gap-1.5 text-[11px]">
                  <span className="font-medium text-tx-primary">{reply.displayName || reply.username || t("editorExtra.anonymous")}</span>
                  <span className="text-tx-tertiary">{formatCommentTime(reply.createdAt, t, i18n.resolvedLanguage || i18n.language)}</span>
                  {canDeleteReply && (
                    <button
                      type="button"
                      onClick={() => onDelete(reply)}
                      className="ml-auto rounded p-1 text-tx-tertiary hover:text-red-500"
                      title={t("editorExtra.deleteReply")}
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-tx-secondary">{reply.content}</p>
              </div>
            );
          })}
        </div>
      )}
    </article>
  );
}

export default function InlineCommentBridge() {
  const { t } = useTranslation();
  const [currentNote, setCurrentNote] = useState<Note | null>(() => latestTrackedNote);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [comments, setComments] = useState<ShareComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const panelOpenRef = useRef(panelOpen);
  const panelViewport = useVisibleViewport(panelOpen);
  const [selectionDraft, setSelectionDraft] = useState<SelectionDraft | null>(null);
  const [pendingAnchor, setPendingAnchor] = useState<TextCommentAnchor | null>(null);
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<ShareComment | null>(null);
  const [composer, setComposer] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const externalCloseRef = useRef<(() => void) | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const loadRequestRef = useRef(0);
  const [requestedComment, setRequestedComment] = useState<{ noteId: string; commentId: string } | null>(null);
  const revealComposer = useCallback(() => {
    const footer = textareaRef.current?.closest("footer");
    // 小高度横屏下只滚动输入区，保留面板顶栏和评论列表的位置。
    if (footer) footer.scrollTop = footer.scrollHeight;
  }, []);
  useEffect(() => { panelOpenRef.current = panelOpen; }, [panelOpen]);
  useEffect(() => {
    if (panelOpen && document.activeElement === textareaRef.current) revealComposer();
  }, [panelOpen, panelViewport, revealComposer]);

  useEffect(() => {
    installNoteApiTracking();
    return subscribeTrackedNote(setCurrentNote);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadCurrentUser = () => {
      let token = "";
      try { token = localStorage.getItem("nowen-token") || ""; } catch { /* ignore */ }
      if (!token) {
        setCurrentUser(null);
        return;
      }
      api.getMe()
        .then((user) => { if (!cancelled) setCurrentUser(user); })
        .catch(() => { if (!cancelled) setCurrentUser(null); });
    };
    loadCurrentUser();
    window.addEventListener("nowen:token-changed", loadCurrentUser);
    return () => {
      cancelled = true;
      window.removeEventListener("nowen:token-changed", loadCurrentUser);
    };
  }, []);

  const loadComments = useCallback(async (noteId: string, quiet = false) => {
    const requestId = ++loadRequestRef.current;
    if (isMobileLocalMode()) {
      setComments([]);
      if (!quiet) setCommentsLoading(false);
      return;
    }
    if (!quiet) setCommentsLoading(true);
    try {
      const data = await api.getNoteComments(noteId);
      if (requestId === loadRequestRef.current) setComments(data);
    } catch (error: any) {
      // 打开笔记时顺带读一次批注，没打开面板的人不需要知道没读到。
      if (!quiet && panelOpenRef.current) toast.error(error?.message || t("editorExtra.loadCommentsFailed"));
    } finally {
      if (!quiet && requestId === loadRequestRef.current) setCommentsLoading(false);
    }
  }, []);

  useEffect(() => {
    setComments([]);
    if (!currentNote?.id) return;
    setActiveCommentId(null);
    setReplyTo(null);
    setPendingAnchor(null);
    void loadComments(currentNote.id);
  }, [currentNote?.id, loadComments]);

  useEffect(() => {
    if (!panelOpen || !currentNote?.id) return;
    const timer = window.setInterval(() => void loadComments(currentNote.id, true), 10_000);
    const onFocus = () => void loadComments(currentNote.id, true);
    window.addEventListener("focus", onFocus);
    window.addEventListener(COMMENTS_CHANGED_EVENT, onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(COMMENTS_CHANGED_EVENT, onFocus);
    };
  }, [currentNote?.id, loadComments, panelOpen]);

  const closePanel = useCallback(() => {
    setPanelOpen(false);
    setRequestedComment(null);
    setPendingAnchor(null);
    setReplyTo(null);
    setComposer("");
    setActiveCommentId(null);
    clearCommentHighlights();
    const callback = externalCloseRef.current;
    externalCloseRef.current = null;
    callback?.();
  }, []);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<OpenInlineCommentPanelDetail>).detail;
      if (!detail?.noteId) return;
      externalCloseRef.current = detail.onClose || null;
      setRequestedComment(detail.commentId ? { noteId: detail.noteId, commentId: detail.commentId } : null);
      setPendingAnchor(detail.anchor || null);
      setPanelOpen(true);
      setSelectionDraft(null);
      api.getNote(detail.noteId)
        .then((note) => {
          publishTrackedNote(note);
          setCurrentNote(note);
          void loadComments(note.id);
        })
        .catch((error: unknown) => toast.error((error instanceof Error && error.message) || t("editorExtra.openCommentFailed")));
      window.setTimeout(() => textareaRef.current?.focus(), 120);
    };
    const onClose = () => closePanel();
    window.addEventListener(OPEN_INLINE_COMMENT_PANEL_EVENT, onOpen as EventListener);
    window.addEventListener(CLOSE_INLINE_COMMENT_PANEL_EVENT, onClose);
    return () => {
      window.removeEventListener(OPEN_INLINE_COMMENT_PANEL_EVENT, onOpen as EventListener);
      window.removeEventListener(CLOSE_INLINE_COMMENT_PANEL_EVENT, onClose);
    };
  }, [closePanel, loadComments]);

  useEffect(() => {
    const target = requestedComment;
    if (!target || target.noteId !== currentNote?.id) return;
    let thread = comments.find((comment) => comment.id === target.commentId);
    if (!thread) return;
    const visited = new Set<string>();
    while (thread.parentId && !visited.has(thread.id)) {
      visited.add(thread.id);
      const parent = comments.find((comment) => comment.id === thread!.parentId);
      if (!parent) break;
      thread = parent;
    }
    setRequestedComment(null);
    setActiveCommentId(thread.id);
    if (thread.isResolved) setShowResolved(true);
    focusCommentAnchor(thread);
  }, [comments, currentNote?.id, requestedComment]);

  useEffect(() => {
    if (!panelOpen || !activeCommentId || commentsLoading) return;
    const thread = Array.from(document.querySelectorAll<HTMLElement>("[data-comment-thread-id]"))
      .find((element) => element.dataset.commentThreadId === activeCommentId);
    thread?.scrollIntoView?.({ block: "nearest" });
  }, [panelOpen, activeCommentId, showResolved, commentsLoading]);

  const [surfaceVersion, setSurfaceVersion] = useState(0);
  useEffect(() => {
    const onSurfaceReady = () => setSurfaceVersion((value) => value + 1);
    window.addEventListener(SURFACE_READY_EVENT, onSurfaceReady);
    return () => window.removeEventListener(SURFACE_READY_EVENT, onSurfaceReady);
  }, []);

  useEffect(() => {
    let frame = 0;
    let suppressedByExternalInteraction = false;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        setSelectionDraft(suppressedByExternalInteraction ? null : readSelectionDraft());
      });
    };
    const bindDocument = (doc: Document, iframe?: HTMLIFrameElement) => {
      const hideOnPointerDown = (event: PointerEvent) => {
        const target = event.target as Element | null;
        if (!iframe && target?.closest("[data-inline-comment-ui]")) return;
        suppressedByExternalInteraction = !findEditorRoot(event.target as Node | null, iframe);
        if (suppressedByExternalInteraction) setSelectionDraft(null);
      };
      doc.addEventListener("selectionchange", update);
      doc.addEventListener("mouseup", update);
      doc.addEventListener("keyup", update);
      doc.addEventListener("pointerdown", hideOnPointerDown);
      return () => {
        doc.removeEventListener("selectionchange", update);
        doc.removeEventListener("mouseup", update);
        doc.removeEventListener("keyup", update);
        doc.removeEventListener("pointerdown", hideOnPointerDown);
      };
    };

    const cleanups: Array<() => void> = [bindDocument(document)];
    for (const iframe of getCommentIframes()) {
      const iframeDoc = getIframeDocument(iframe);
      if (iframeDoc) cleanups.push(bindDocument(iframeDoc, iframe));
    }
    return () => {
      cancelAnimationFrame(frame);
      cleanups.forEach((cleanup) => cleanup());
    };
  }, [currentNote?.id, surfaceVersion]);

  useEffect(() => {
    let frame = 0;
    const render = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => renderCommentHighlights(comments, activeCommentId));
    };
    render();
    window.addEventListener("resize", render);
    document.addEventListener("scroll", render, true);
    const iframeCleanups: Array<() => void> = [];
    for (const iframe of getCommentIframes()) {
      const iframeDoc = getIframeDocument(iframe);
      if (!iframeDoc) continue;
      iframeDoc.addEventListener("scroll", render, true);
      iframeCleanups.push(() => iframeDoc.removeEventListener("scroll", render, true));
    }
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", render);
      document.removeEventListener("scroll", render, true);
      iframeCleanups.forEach((cleanup) => cleanup());
      clearCommentHighlights();
    };
  }, [activeCommentId, comments, currentNote?.id, surfaceVersion]);

  useEffect(() => {
    const bindPointerUp = (doc: Document, iframe?: HTMLIFrameElement) => {
      const onPointerUp = (event: PointerEvent) => {
        const selection = iframe ? doc.defaultView?.getSelection() : window.getSelection();
        if (selection && !selection.isCollapsed) return;
        const root = findEditorRoot(event.target as Node | null, iframe);
        if (!root || comments.length === 0) return;
        const documentInfo = getEditorDocument(root, iframe);
        if (!documentInfo) return;
        const offset = caretOffsetFromPoint(documentInfo, event.clientX, event.clientY);
        if (offset == null) return;
        const hit = comments.find((comment) => {
          if (comment.parentId || comment.isResolved) return false;
          const anchor = parseTextCommentAnchor(comment.anchorData);
          if (!anchor || !anchorMatchesSurface(anchor.editor, documentInfo.editor)) return false;
          const resolved = resolveAnchorInDocument(documentInfo, anchor);
          return !!resolved && offset >= resolved.start && offset <= resolved.end;
        });
        if (!hit) return;
        setActiveCommentId(hit.id);
        setPanelOpen(true);
        setPendingAnchor(null);
        window.setTimeout(() => {
          document.querySelector(`[data-comment-thread-id="${hit.id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
        }, 80);
      };
      doc.addEventListener("pointerup", onPointerUp);
      return () => doc.removeEventListener("pointerup", onPointerUp);
    };

    const cleanups: Array<() => void> = [bindPointerUp(document)];
    for (const iframe of getCommentIframes()) {
      const iframeDoc = getIframeDocument(iframe);
      if (iframeDoc) cleanups.push(bindPointerUp(iframeDoc, iframe));
    }
    return () => cleanups.forEach((cleanup) => cleanup());
  }, [comments, currentNote?.id, surfaceVersion]);

  const openFromSelection = useCallback(() => {
    if (!selectionDraft) return;
    publishTrackedNote(selectionDraft.note);
    setCurrentNote(selectionDraft.note);
    setPendingAnchor(selectionDraft.anchor);
    setReplyTo(null);
    setComposer("");
    setPanelOpen(true);
    setSelectionDraft(null);
    window.setTimeout(() => textareaRef.current?.focus(), 100);
  }, [selectionDraft]);

  const activateThread = useCallback((comment: ShareComment) => {
    setActiveCommentId(comment.id);
    setPanelOpen(true);
    const located = focusCommentAnchor(comment);
    if (!located) toast.warning(t("editorExtra.quoteMissing"));
  }, []);

  const submitComment = useCallback(async () => {
    const note = currentNote;
    const content = composer.trim();
    if (!note || !content || submitting || !canCommentOnNote(note)) return;
    setSubmitting(true);
    try {
      const created = await api.addNoteComment(note.id, {
        content,
        parentId: replyTo?.id,
        anchorData: !replyTo && pendingAnchor ? serializeTextCommentAnchor(pendingAnchor) : undefined,
      });
      setComments((items) => [...items, created]);
      setComposer("");
      setReplyTo(null);
      if (!created.parentId) {
        setPendingAnchor(null);
        setActiveCommentId(created.id);
      }
      toast.success(replyTo ? t("editorExtra.replySent") : pendingAnchor ? t("editorExtra.annotationAdded") : t("editorExtra.commentAdded"));
    } catch (error: any) {
      toast.error(error?.message || t("editorExtra.sendFailed"));
    } finally {
      setSubmitting(false);
    }
  }, [composer, currentNote, pendingAnchor, replyTo, submitting]);

  const deleteComment = useCallback(async (comment: ShareComment) => {
    if (!currentNote) return;
    try {
      await api.deleteNoteComment(currentNote.id, comment.id);
      await loadComments(currentNote.id, true);
      if (activeCommentId === comment.id) setActiveCommentId(null);
      toast.success(t("editorExtra.commentDeleted"));
    } catch (error: any) {
      toast.error(error?.message || t("editorExtra.deleteFailed"));
    }
  }, [activeCommentId, currentNote, loadComments]);

  const toggleResolved = useCallback(async (comment: ShareComment) => {
    if (!currentNote) return;
    try {
      const updated = await api.toggleCommentResolved(currentNote.id, comment.id);
      setComments((items) => items.map((item) => item.id === updated.id ? updated : item));
    } catch (error: any) {
      toast.error(error?.message || t("editorExtra.statusFailed"));
    }
  }, [currentNote]);

  const topComments = useMemo(() => comments.filter((comment) => !comment.parentId), [comments]);
  const visibleComments = useMemo(
    () => topComments.filter((comment) => showResolved || !comment.isResolved),
    [showResolved, topComments],
  );
  const unresolvedCount = topComments.filter((comment) => !comment.isResolved).length;
  const canComment = canCommentOnNote(currentNote);
  const canManage = canManageComments(currentNote);

  return createPortal(
    <>
      {selectionDraft && (
        <button
          type="button"
          data-inline-comment-ui
          onMouseDown={(event) => event.preventDefault()}
          onClick={openFromSelection}
          className="fixed z-[88] flex h-9 w-9 items-center justify-center rounded-lg border border-app-border bg-app-elevated text-accent-primary shadow-lg transition-transform hover:scale-105 hover:bg-app-hover"
          style={{ top: selectionDraft.top, left: selectionDraft.left }}
          title={t("comments.addInline", { defaultValue: "添加批注" })}
          aria-label={t("comments.addInline", { defaultValue: "添加批注" })}
        >
          <MessageSquarePlus size={17} />
        </button>
      )}

      {panelOpen && (
        <div className="fixed z-[89] pointer-events-none" style={panelViewport} data-inline-comment-ui>
          <button
            type="button"
            className="absolute inset-0 pointer-events-auto bg-black/20 md:hidden"
            onClick={closePanel}
            aria-label={t("editorExtra.closeComments")}
          />
          <aside className="nowen-inline-comment-panel pointer-events-auto absolute inset-y-0 right-0 flex min-h-0 w-full flex-col overflow-hidden border-l border-app-border bg-app-elevated shadow-2xl sm:w-[390px]">
            <header className="flex shrink-0 items-center gap-3 border-b border-app-border px-4 py-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent-primary/10 text-accent-primary">
                <MessageCircle size={18} />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-semibold text-tx-primary">{t("editorExtra.commentsTitle")}</h2>
                <p className="truncate text-[11px] text-tx-tertiary">
                  {currentNote?.title || t("editorExtra.currentNote")} · {t("editorExtra.unresolved", { count: unresolvedCount })}
                </p>
              </div>
              <button
                type="button"
                onClick={closePanel}
                className="rounded-lg p-2 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
                aria-label={t("editorExtra.close")}
              >
                <X size={17} />
              </button>
            </header>

            <div className="flex shrink-0 items-center justify-between border-b border-app-border px-4 py-2">
              <span className="text-xs text-tx-tertiary">{t("editorExtra.discussions", { count: topComments.length })}</span>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-tx-secondary">
                <input
                  type="checkbox"
                  checked={showResolved}
                  onChange={(event) => setShowResolved(event.target.checked)}
                  className="accent-accent-primary"
                />
                {t("editorExtra.showResolved")}
              </label>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3">
              {commentsLoading ? (
                <div className="flex h-40 items-center justify-center text-tx-tertiary">
                  <Loader2 size={20} className="animate-spin" />
                </div>
              ) : visibleComments.length === 0 ? (
                <div className="flex h-52 flex-col items-center justify-center text-center">
                  <MessageCircle size={30} className="mb-3 text-tx-tertiary/30" />
                  <p className="text-sm text-tx-secondary">{t("editorExtra.noComments")}</p>
                  <p className="mt-1 max-w-56 text-xs leading-5 text-tx-tertiary">
                    {t("editorExtra.commentHint")}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {visibleComments.map((comment) => (
                    <CommentThread
                      key={comment.id}
                      comment={comment}
                      replies={comments.filter((reply) => reply.parentId === comment.id)}
                      active={activeCommentId === comment.id}
                      currentUser={currentUser}
                      canManage={canManage}
                      onActivate={activateThread}
                      onReply={(target) => {
                        setReplyTo(target);
                        setPendingAnchor(null);
                        window.setTimeout(() => textareaRef.current?.focus(), 0);
                      }}
                      onDelete={deleteComment}
                      onResolve={toggleResolved}
                    />
                  ))}
                </div>
              )}
            </div>

            {canComment ? (
              <footer className="min-h-0 shrink overflow-y-auto overscroll-contain border-t border-app-border bg-app-surface/80 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
                {replyTo && (
                  <div className="mb-2 flex items-center gap-2 rounded-lg bg-app-hover px-2.5 py-1.5 text-xs text-tx-secondary">
                    <Reply size={13} />
                    <span className="min-w-0 flex-1 truncate">{t("editorExtra.replyTo", { name: replyTo.displayName || replyTo.username || t("editorExtra.comment") })}</span>
                    <button type="button" onClick={() => setReplyTo(null)} className="rounded p-1 hover:bg-app-active">
                      <X size={12} />
                    </button>
                  </div>
                )}
                {!replyTo && pendingAnchor && (
                  <div className="mb-2 rounded-lg border-l-2 border-amber-400 bg-amber-400/8 px-2.5 py-2 text-xs text-tx-secondary">
                    <div className="mb-1 flex items-center gap-1.5 font-medium text-amber-600 dark:text-amber-400">
                      <Quote size={12} />
                      {t("editorExtra.annotateSelection")}
                    </div>
                    <p className="line-clamp-2 leading-5">{compactAnchorQuote(pendingAnchor, 160)}</p>
                    <button type="button" onClick={() => setPendingAnchor(null)} className="mt-1 text-[11px] text-tx-tertiary hover:text-tx-primary">
                      {t("editorExtra.wholeNoteComment")}
                    </button>
                  </div>
                )}
                <div className="flex items-end gap-2">
                  <textarea
                    ref={textareaRef}
                    onFocus={revealComposer}
                    value={composer}
                    onChange={(event) => setComposer(event.target.value)}
                    onKeyDown={(event) => {
                      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                        event.preventDefault();
                        void submitComment();
                      }
                    }}
                    rows={3}
                    maxLength={1000}
                    placeholder={replyTo ? t("editorExtra.replyInput") : pendingAnchor ? t("editorExtra.annotationInput") : t("editorExtra.commentInput")}
                    className="min-h-[72px] flex-1 resize-none rounded-xl border border-app-border bg-app-bg px-3 py-2 text-sm text-tx-primary outline-none placeholder:text-tx-tertiary focus:border-accent-primary/60"
                  />
                  <button
                    type="button"
                    disabled={!composer.trim() || submitting}
                    onClick={() => void submitComment()}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-primary text-white transition-opacity disabled:cursor-not-allowed disabled:opacity-40"
                    title={t("editorExtra.send")}
                  >
                    {submitting ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
                  </button>
                </div>
              </footer>
            ) : (
              <footer className="flex shrink-0 items-center gap-2 border-t border-app-border px-4 py-3 text-xs text-tx-tertiary">
                <AlertTriangle size={14} />
                {t("editorExtra.commentsReadOnly")}
              </footer>
            )}
          </aside>
        </div>
      )}
    </>,
    document.body,
  );
}
