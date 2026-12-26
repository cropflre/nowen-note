import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Bold, Code, Eraser, Eye, Highlighter, ImagePlus, Italic, List, StickyNote, Strikethrough } from "lucide-react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import { resolveNodeAttachments } from "@/lib/diagram/attachments";
import { applyMark, isNodeImage, textRuns } from "@/lib/diagram/nodeContent";
import { nodePictureUrl } from "@/lib/diagram/nodePicture";
import type { DiagramAttachment, MindMap, MindMapNode } from "@/types";
import DiagramPopover from "./DiagramPopover";
import AttachmentViewer from "./AttachmentViewer";
import { isolatePointerEvents } from "./isolateEvents";

const action = "inline-flex h-9 min-w-9 items-center justify-center rounded-lg text-tx-secondary hover:bg-app-hover focus-visible:ring-2 focus-visible:ring-accent-primary disabled:opacity-40";
const formats = [
  { key: "bold", label: "tiptap.bold", icon: Bold, syntax: "**" },
  { key: "italic", label: "tiptap.italic", icon: Italic, syntax: "*" },
  { key: "strike", label: "tiptap.strikethrough", icon: Strikethrough, syntax: "~~" },
  { key: "highlight", label: "tiptap.highlight", icon: Highlighter, syntax: "==" },
] as const;

export function BranchTitle({ node }: { node: Pick<MindMapNode, "text" | "textMarks"> }) {
  if (!node.textMarks) return <>{node.text}</>;
  return <>{textRuns(node.text, node.textMarks).map(run => (
    <span key={run.start} className={run.highlight ? "rounded-sm bg-amber-200 text-zinc-900" : undefined}
      style={{ fontWeight: run.bold ? 800 : undefined, fontStyle: run.italic ? "italic" : undefined,
        textDecoration: run.strike ? "line-through" : undefined, color: run.color }}>
      {run.text}
    </span>
  ))}</>;
}

export function BranchImage({ file, width, height, onZoom }: { file: DiagramAttachment; width?: number; height?: number; onZoom?: (file: DiagramAttachment) => void }) {
  const { t } = useTranslation();
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () => nodePictureUrl(file.id).then(src => {
      if (live) { setUrl(src); setFailed(false); }
    }, () => { if (live) setFailed(true); });
    void load();
    window.addEventListener("online", load);
    return () => { live = false; window.removeEventListener("online", load); };
  }, [file.id]);
  return <>
    <button type="button" {...isolatePointerEvents} aria-label={file.name}
      className="mx-auto block max-w-full cursor-zoom-in overflow-hidden rounded-md text-xs"
      style={{ width, height }} onClick={event => { event.stopPropagation(); if (onZoom) onZoom(file); else setZoom(true); }}>
      {url && !failed ? <img src={url} alt={file.name} draggable={false} loading="lazy"
        className="mx-auto h-full max-h-72 w-full object-contain" onError={() => setFailed(true)} />
        : failed ? t("diagram.attachments.loadFailed") : file.name}
    </button>
    {zoom && createPortal(<div {...isolatePointerEvents} onKeyDown={e => e.stopPropagation()}>
      <AttachmentViewer attachment={file} onClose={() => setZoom(false)} />
    </div>, document.body)}
  </>;
}

// 只将 Markdown 的普通文本里的 ==重点== 转为 mark，代码块和原始 HTML 不参与。
function highlightText() {
  type Part = { type: string; value?: string; children?: Part[] };
  function visit(parent: Part) {
    if (!parent.children) return;
    parent.children = parent.children.flatMap((part): Part[] => {
      if (part.type !== "text" || !part.value?.includes("==")) { visit(part); return [part]; }
      return part.value.split(/==([^=\n]+)==/g).map((value, index) => index % 2
        ? { type: "highlight", data: { hName: "mark" }, children: [{ type: "text", value }] }
        : { type: "text", value });
    });
  }
  return visit;
}

function NotePreview({ node, onZoom }: { node: MindMapNode; onZoom?: (file: DiagramAttachment) => void }) {
  const components = useMemo<Components>(() => {
    const files = resolveNodeAttachments(node.attachments);
    return {
      a: ({ children }) => <>{children}</>,
      img: ({ src, alt }) => {
        const file = files.find(item => item.noteKey && src === "#" + item.noteKey && isNodeImage(item));
        return file ? <BranchImage key={file.id} file={file} onZoom={onZoom} /> : <span>{alt}</span>;
      },
    };
  }, [node.attachments, onZoom]);
  return <div className="break-words text-sm leading-relaxed text-tx-primary [&_p]:whitespace-pre-wrap [&_li]:whitespace-pre-wrap [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-5 [&_ol]:pl-5 [&_pre]:overflow-auto [&_code]:bg-app-hover [&_mark]:rounded-sm [&_mark]:bg-amber-200 [&_mark]:text-zinc-900">
    <Markdown skipHtml remarkPlugins={[remarkGfm, highlightText]} components={components}>{node.note}</Markdown>
  </div>;
}

export function NoteBadge({ node, onOpen, mobile }: { node: MindMapNode; onOpen: (el: HTMLElement) => void; mobile: boolean }) {
  const { t } = useTranslation();
  const [anchor, setAnchor] = useState<DOMRect>();
  return <button type="button" aria-label={t("mindMap.setNote")}
    className="relative mr-0.5 inline-flex !min-h-0 !min-w-0 shrink-0 text-amber-500 before:absolute before:-m-1 before:h-5 before:w-5"
    onMouseEnter={e => { if (!mobile) setAnchor(e.currentTarget.getBoundingClientRect()); }}
    onMouseLeave={() => setAnchor(undefined)} onDoubleClick={e => e.stopPropagation()}
    onClick={e => { e.stopPropagation(); setAnchor(undefined); onOpen(e.currentTarget); }}>
    <StickyNote size={10} />
    {anchor && createPortal(<div role="tooltip"
      className="pointer-events-none fixed z-[10039] max-h-56 w-72 max-w-[95vw] overflow-hidden rounded-xl border border-app-border bg-app-elevated p-3 shadow-lg"
      style={{ left: Math.max(4, Math.min(anchor.left, window.innerWidth - 296)), top: Math.max(4, Math.min(anchor.bottom + 6, window.innerHeight - 232)) }}>
      <NotePreview node={node} />
    </div>, document.body)}
  </button>;
}

export function BranchEditor({ map, node, kind, anchor, mobile, onClose, onEdit, onImage }: {
  map: MindMap; node: MindMapNode; kind: "note" | "format"; anchor: HTMLElement; mobile: boolean;
  onClose: () => void;
  onEdit: (patch: Pick<MindMapNode, "note" | "textMarks">) => void;
  onImage: (file: DiagramAttachment, offset: number) => void;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState<DiagramAttachment>();
  const editable = map.canEdit !== false;
  const note = node.note ?? "";
  const insert = (syntax: string) => {
    const el = area.current!;
    const { selectionStart: start, selectionEnd: end } = el;
    const value = note.slice(start, end);
    const list = syntax === "- ";
    const replacement = list ? value.replace(/^/gm, "- ") : syntax + value + syntax;
    onEdit({ note: note.slice(0, start) + replacement + note.slice(end) });
    el.focus();
    el.setSelectionRange(start + syntax.length, start + replacement.length - (list ? 0 : syntax.length));
  };
  const upload = async (file: File) => {
    if (busy || !editable || map.attachmentsUnavailable) return;
    if (!isNodeImage({ mimeType: file.type })) return toast.error(t("mindMap.imageType"));
    setBusy(true);
    try {
      const saved = await api.mindMapFiles.upload(map, file);
      onImage({ id: saved.id, name: saved.filename, size: saved.size, mimeType: saved.mimeType }, area.current?.selectionEnd ?? note.length);
    } catch {
      toast.error(t("mindMap.imageFailed"));
    } finally {
      setBusy(false);
    }
  };
  const format = (key: Parameters<typeof applyMark>[2], color?: string) => {
    const el = input.current!;
    const start = el.selectionStart ?? 0, end = el.selectionEnd ?? 0;
    onEdit({ textMarks: applyMark(node, start === end ? { start: 0, end: node.text.length } : { start, end }, key, color) });
    el.focus();
    el.setSelectionRange(start, end);
  };
  if (zoom) return createPortal(<div {...isolatePointerEvents} onKeyDown={e => e.stopPropagation()}>
    <AttachmentViewer attachment={zoom} onClose={() => setZoom(undefined)} />
  </div>, document.body);
  return <DiagramPopover anchor={anchor} title={t(kind === "note" ? "mindMap.setNote" : "mindMap.formatTitle")}
    isMobile={mobile} width={390} onClose={onClose}>
    <div className="space-y-2 p-3 text-sm text-tx-primary">
      {kind === "format" && <>
        <label className="block text-xs text-tx-secondary">{t("mindMap.formatHint")}
          <input ref={input} readOnly value={node.text}
            className="mt-2 block w-full rounded-lg border border-app-border bg-app-hover px-3 py-2 text-base text-tx-primary" />
        </label>
        <div className="break-words py-1"><BranchTitle node={node} /></div>
      </>}
      {editable && <div className="flex flex-wrap items-center gap-0.5">
        {formats.map(({ icon: Icon, key, label, syntax }) => (
          <button key={key} className={action} aria-label={t(label)} title={t(label)}
            onMouseDown={e => e.preventDefault()} onClick={() => kind === "format" ? format(key) : insert(syntax)}><Icon size={16} /></button>
        ))}
        {kind === "format" ? <>
          <input type="color" aria-label={t("tiptap.fontColor")} title={t("tiptap.fontColor")} className="mx-1 h-6 w-6 cursor-pointer"
            onChange={e => format("color", e.target.value)} />
          <button className={action} aria-label={t("mindMap.clearFormat")} title={t("mindMap.clearFormat")}
            onClick={() => format("clear")}><Eraser size={16} /></button>
        </> : <>
          <button className={action} title={t("tiptap.inlineCode")} aria-label={t("tiptap.inlineCode")} onClick={() => insert("\u0060")}><Code size={16} /></button>
          <button className={action} title={t("tiptap.bulletList")} aria-label={t("tiptap.bulletList")} onClick={() => insert("- ")}><List size={16} /></button>
          <button className={action} title={t("mindMap.image")} aria-label={t("mindMap.image")} disabled={busy || !!map.attachmentsUnavailable}
            onClick={() => input.current?.click()}><ImagePlus size={16} /></button>
          <input ref={input} hidden type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp"
            onChange={e => { const file = e.target.files?.[0]; if (file) void upload(file); e.target.value = ""; }} />
        </>}
      </div>}
      {kind === "note" && <>
        {editable && <textarea ref={area} aria-label={t("mindMap.enterNote")} placeholder={t("mindMap.noteHint")} rows={5}
          className="block w-full resize-y rounded-lg border border-app-border bg-app-hover p-2 text-base focus:border-accent-primary sm:text-sm"
          value={note} onChange={e => onEdit({ note: e.target.value || undefined })}
          onPaste={e => {
            const file = e.clipboardData.files[0];
            if (file?.type.startsWith("image/")) { e.preventDefault(); void upload(file); }
          }} />}
        {editable && resolveNodeAttachments(node.attachments).filter(isNodeImage).map(file =>
          <button key={file.id} data-insert-note-image="true" className="mr-2 inline-flex max-w-full items-center gap-1 rounded-lg bg-app-hover px-2 py-1 text-xs"
            onClick={() => onImage(file, area.current?.selectionEnd ?? note.length)}><ImagePlus size={14} /><span className="truncate">{file.name}</span></button>)}
        {note && <><div className="flex items-center gap-1 text-xs text-tx-tertiary"><Eye size={13} />{t("codeToolbar.preview")}</div>
          <NotePreview node={node} onZoom={setZoom} /></>}
      </>}
    </div>
  </DiagramPopover>;
}
