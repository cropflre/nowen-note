import AssetDescription from "../fileExplorer/AssetDescription";
import PluginInspector from "../PluginInspector";
import AssetTagEditor from "../fileExplorer/AssetTagEditor";
/**
 * AttachmentDetailDrawer
 * ---------------------------------------------------------------------------
 * 复用型「附件详情抽屉」，FileManager（文件管理中心）与 TiptapEditor
 * （编辑器内点击附件链接）共用同一套交互。
 *
 * 设计要点：
 *   - 组件自管 detail 加载：传入 attachmentId，内部通过 api.files.get 拉数据。
 *   - 副作用回调只用于通知调用方刷新列表等附加动作。
 *   - 删除按钮默认隐藏，FileManager 显式开启。
 *   - 跳转笔记按钮可选；不传时引用列表只读展示。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  X,
  Trash2,
  ExternalLink,
  Download,
  Loader2,
  Copy,
  Link2,
  Maximize2,
  Minimize2,
  ShieldCheck,
  ChevronDown,
  FileText,
  BrainCircuit,
  GitBranch,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { api, getCurrentWorkspace, resolveAttachmentUrl } from "@/lib/api";
import { FileDetail } from "@/types";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import { confirm as confirmDialog } from "@/components/ui/confirm";
import { copyText } from "@/lib/clipboard";
import { createStableFileShareUrl } from "@/lib/fileShareClipboard";
import { downloadAttachment } from "@/lib/downloadFile";
import {
  formatImageHostSnippet,
  imageHostFormatLabel,
  type ImageHostFormat,
} from "@/lib/imageHostFormats";
import AttachmentPreview from "@/components/attachmentPreview/AttachmentPreview";
import { AndroidFileHandOver, AttachmentOpenWith } from "@/components/AttachmentOpenWith";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { useOverlayEscape } from "@/hooks/useOverlayEscape";
import FileMoveDialog from "@/components/FileMoveDialog";

function humanSize(bytes: number): string {
  if (!bytes || bytes < 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let v = bytes;
  while (v >= 1024 && idx < units.length - 1) {
    v /= 1024;
    idx++;
  }
  return `${v.toFixed(v >= 10 || idx === 0 ? 0 : 2)} ${units[idx]}`;
}

function compactMimeLabel(mimeType: string): string {
  const normalized = String(mimeType || "").split(";", 1)[0].trim().toLowerCase();
  if (!normalized) return "FILE";
  const subtype = normalized.split("/")[1] || normalized;
  const aliases: Record<string, string> = {
    jpeg: "JPEG",
    jpg: "JPEG",
    png: "PNG",
    webp: "WEBP",
    gif: "GIF",
    "svg+xml": "SVG",
    pdf: "PDF",
    plain: "TXT",
    markdown: "MD",
    mp4: "MP4",
    quicktime: "MOV",
    mpeg: "MPEG",
    zip: "ZIP",
  };
  return aliases[subtype] || subtype.toUpperCase();
}

function formatLocalTime(s: string): string {
  if (!s) return "";
  const iso = s.includes("T") ? s : s.replace(" ", "T") + "Z";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return s;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface AttachmentDetailDrawerProps {
  embedded?: boolean;
  onAfterOrganize?: () => void;
  onOpenAttachment?: (id: string) => void;
  onFindSimilar?: (file: FileDetail) => void;
  attachmentId: string | null;
  onClose: () => void;
  onJumpToNote?: (noteId: string) => void;
  onJumpToDiagram?: (diagramId: string) => void;
  onAfterDelete?: (id: string) => void;
  onAfterRename?: (id: string, newFilename: string) => void;
  onAfterMove?: (id: string, folderId: string | null, folderName: string | null) => void;
  /** Called after a public link was copied or external access was toggled. */
  onAfterLinkChange?: (id: string) => void;
  showDelete?: boolean;
  isImageHostMode?: boolean;
  extraHeaderActions?: React.ReactNode;
  renderPreview?: (detail: FileDetail, expanded: boolean) => React.ReactNode;
  /** 传入时，HTML 附件显示「转为可编辑笔记」。 */
  onConvertToNote?: (detail: FileDetail) => void;
}

function isHtmlAttachment(detail: FileDetail): boolean {
  return /\.html?$/i.test(detail.filename || "")
    || /^(?:text\/html|application\/xhtml\+xml)\b/i.test(detail.mimeType || "");
}

export default function AttachmentDetailDrawer({
  attachmentId,
  onClose,
  onJumpToNote,
  onJumpToDiagram,
  onAfterDelete,
  onAfterRename,
  onAfterMove,
  onAfterLinkChange,
  onAfterOrganize,
  onOpenAttachment,
  onFindSimilar,
  showDelete = false,
  isImageHostMode = false,
  extraHeaderActions,
  renderPreview,
  onConvertToNote,
  embedded = false,
}: AttachmentDetailDrawerProps) {
  const { t } = useTranslation();
  const [detail, setDetail] = useState<FileDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const reqIdRef = useRef(0);

  useEffect(() => {
    if (!attachmentId) {
      ++reqIdRef.current;
      setDetail(null);
      return;
    }
    const myReq = ++reqIdRef.current;
    setLoading(true);
    setDetail(null);
    api.files
      .get(attachmentId)
      .then((d) => {
        if (reqIdRef.current === myReq) setDetail(d);
      })
      .catch((err: any) => {
        if (reqIdRef.current !== myReq) return;
        console.error("[AttachmentDetailDrawer] load failed:", err);
        toast.error(err?.message || t("attachmentDetail.loadFailed"));
        onClose();
      })
      .finally(() => {
        if (reqIdRef.current === myReq) setLoading(false);
      });
    return () => { ++reqIdRef.current; };
  }, [attachmentId, onClose, t]);

  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameSubmitting, setRenameSubmitting] = useState(false);
  const [moving, setMoving] = useState(false);
  const [accessSubmitting, setAccessSubmitting] = useState(false);
  useMobileBackClose(!!attachmentId, onClose);
  // Only the server-issued stable link is ever shown; the 12-hour runtime URL never is.
  const [publicLink, setPublicLink] = useState<string | null>(null);
  const [copyingFormat, setCopyingFormat] = useState<ImageHostFormat | null>(null);
  const [expanded, setExpanded] = useState(false);
  // 宽屏的文件管理页里它是右侧的一栏，不是浮层，不能从文件列表抢走焦点；放大后才是。
  // 只在打开或放大时判断：窗口后来变窄，也不能把焦点从列表或上面的弹窗里抢走。
  const sideColumn = useMemo(
    () => !!attachmentId && embedded && !expanded && window.matchMedia("(min-width: 1280px)").matches,
    [attachmentId, embedded, expanded],
  );
  const panelRef = useOverlayEscape<HTMLDivElement>(!!attachmentId && !sideColumn, () => {
    if (embedded && expanded) setExpanded(false);
    else onClose();
  });
  const [isMobile, setIsMobile] = useState(() => (
    typeof window !== "undefined" ? window.matchMedia("(max-width: 639px)").matches : false
  ));
  const [mobileShareOpen, setMobileShareOpen] = useState(false);
  const [mobileInfoOpen, setMobileInfoOpen] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const sync = () => setIsMobile(mq.matches);
    mq.addEventListener("change", sync);
    sync();
    return () => mq.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    setRenaming(false);
    setRenameDraft("");
    setRenameSubmitting(false);
    setMoving(false);
    setAccessSubmitting(false);
    setPublicLink(null);
    setCopyingFormat(null);
    setExpanded(false);
    setMobileShareOpen(isImageHostMode);
    setMobileInfoOpen(false);
  }, [attachmentId, isImageHostMode]);

  const startRename = useCallback(() => {
    if (!detail) return;
    setRenameDraft(detail.filename || "");
    setRenaming(true);
  }, [detail]);

  const cancelRename = useCallback(() => {
    setRenaming(false);
    setRenameDraft("");
  }, []);

  const submitRename = useCallback(async () => {
    if (!detail) return;
    const next = renameDraft.trim();
    if (!next) {
      toast.error(t("attachmentDetail.filenameRequired"));
      return;
    }
    if (next === detail.filename) {
      cancelRename();
      return;
    }
    setRenameSubmitting(true);
    try {
      const res = await api.files.rename(detail.id, next);
      const finalName = res.filename;
      setDetail((prev) => (prev ? { ...prev, filename: finalName } : prev));
      if (!res.unchanged) toast.success(t("attachmentDetail.renamed"));
      setRenaming(false);
      setRenameDraft("");
      onAfterRename?.(detail.id, finalName);
    } catch (err: any) {
      console.error("[AttachmentDetailDrawer] rename failed:", err);
      toast.error(err?.message || t("attachmentDetail.renameFailed"));
    } finally {
      setRenameSubmitting(false);
    }
  }, [detail, renameDraft, cancelRename, onAfterRename, t]);

  const copySnippet = useCallback(
    async (format: ImageHostFormat) => {
      if (!detail || detail.externalAccessEnabled === false || copyingFormat) return;
      const currentId = detail.id;
      const filename = detail.filename;
      const requestId = reqIdRef.current;
      setCopyingFormat(format);
      try {
        // Copy only the server-issued stable link; never a runtime signed URL or a private fallback.
        const url = await createStableFileShareUrl(currentId);
        if (reqIdRef.current !== requestId) return;
        if (!/^https?:\/\//i.test(url)) {
          toast.error(t("attachmentDetail.copyFailed"));
          return;
        }
        setPublicLink(url);
        onAfterLinkChange?.(currentId);
        const copied = await copyText(formatImageHostSnippet(format, url, filename));
        if (reqIdRef.current !== requestId) return;
        if (copied) toast.success(t("attachmentDetail.copiedFormat", { format: imageHostFormatLabel(format) }));
        else toast.error(t("attachmentDetail.copyFailed"));
      } catch (err: unknown) {
        if (reqIdRef.current === requestId) toast.error(err instanceof Error && err.message ? err.message : t("attachmentDetail.copyFailed"));
      } finally {
        if (reqIdRef.current === requestId) setCopyingFormat(null);
      }
    },
    [copyingFormat, detail, onAfterLinkChange, t],
  );

  const toggleExternalAccess = async () => {
    if (!detail || accessSubmitting) return;
    const currentId = detail.id;
    const requestId = reqIdRef.current;
    setAccessSubmitting(true);
    try {
      const res = await api.files.setExternalAccess(currentId, detail.externalAccessEnabled === false);
      if (reqIdRef.current !== requestId) return;
      setDetail((prev) => prev?.id === currentId ? { ...prev, externalAccessEnabled: res.externalAccessEnabled } : prev);
      // Turning access off revokes the link and turning it back on never revives it.
      setPublicLink(null);
      toast.success(t(res.externalAccessEnabled ? "fileManager.externalEnabled" : "fileManager.externalDisabled"));
      onAfterLinkChange?.(currentId);
    } catch (err: unknown) {
      if (reqIdRef.current === requestId) toast.error(err instanceof Error ? err.message : t("fileManager.accessFailed"));
    } finally {
      if (reqIdRef.current === requestId) setAccessSubmitting(false);
    }
  };

  const [downloading, setDownloading] = useState(false);
  const handleDownload = useCallback(async () => {
    if (!detail || downloading) return;
    setDownloading(true);
    try {
      await downloadAttachment(resolveAttachmentUrl(detail.url), detail.filename);
    } catch (err: any) {
      console.error("[AttachmentDetailDrawer] download failed:", err);
      toast.error(t("attachmentDetail.downloadFailed", {
        error: err?.message || t("common.unknownError"),
      }));
    } finally {
      setTimeout(() => setDownloading(false), 200);
    }
  }, [detail, downloading, t]);

  const handleDelete = useCallback(async () => {
    if (!detail) return;
    const ok = await confirmDialog({
      title: t("assetTrash.move"),
      description: t("assetTrash.moveHint", { count: 1 }),
      confirmText: t("assetTrash.move"),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.files.remove(detail.id);
      toast.success(t("assetTrash.moved", { count: 1 }));
      const id = detail.id;
      onClose();
      onAfterDelete?.(id);
    } catch (err: any) {
      console.error("[AttachmentDetailDrawer] delete failed:", err);
      toast.error(err?.message || t("attachmentDetail.deleteFailed"));
    }
  }, [detail, onClose, onAfterDelete, t]);

  const retention = detail as (FileDetail & { isAutoCleanupProtected?: boolean; isManualUpload?: boolean }) | null;
  const isAutoCleanupProtected = Boolean(retention?.isAutoCleanupProtected);
  // 从其他设备同步过来、没有记录上传方式的文件同样受保护，但不能说成「手动上传」。
  const isUnknownSource = isAutoCleanupProtected && retention?.isManualUpload === false;

  const renderShareBody = () => (
    <>
      {detail?.canManage && detail.externalAccessEnabled !== undefined && (
        <label className="flex items-center gap-2 text-xs text-tx-primary">
          <input type="checkbox" checked={detail.externalAccessEnabled !== false} disabled={accessSubmitting} onChange={toggleExternalAccess} />
          {t("fileManager.externalAccess")}
        </label>
      )}
      {detail?.externalAccessEnabled !== undefined && <p className="text-[11px] leading-4 text-tx-secondary">{t("fileManager.externalAccessHint")}</p>}
      {detail?.externalAccessEnabled === false ? (
        <p className="text-xs text-tx-secondary">{t("fileManager.externalDisabled")}</p>
      ) : <>
        {publicLink ? (
          <input
            type="text"
            readOnly
            aria-label={t("attachmentDetail.shareLink")}
            value={publicLink}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full px-2 py-1.5 rounded-md border border-app-border bg-app-surface text-[11px] text-tx-primary font-mono outline-none focus:border-accent-primary overflow-x-auto"
          />
        ) : (
          <p className="text-[11px] leading-4 text-tx-secondary">{t("attachmentDetail.publicLinkHint")}</p>
        )}
        <div className="flex flex-wrap gap-1.5">
          {(["url", "markdown", "html"] as ImageHostFormat[]).map((fmt) => (
            <button
              key={fmt}
              disabled={accessSubmitting || copyingFormat !== null}
              onClick={() => void copySnippet(fmt)}
              className={cn(
                "px-2.5 py-1 rounded-md text-[11px] flex items-center gap-1 transition-colors",
                isImageHostMode
                  ? "bg-indigo-500 hover:bg-indigo-600 text-white"
                  : "bg-app-surface border border-app-border hover:bg-app-hover text-tx-primary",
              )}
            >
              {copyingFormat === fmt ? <Loader2 size={11} className="animate-spin" /> : <Copy size={11} />}
              {t("attachmentDetail.copyFormat", { format: imageHostFormatLabel(fmt) })}
            </button>
          ))}
        </div>
      </>}
    </>
  );

  const renderMetadataRows = () => (
    <>
      <MetaRow
        label={t("attachmentDetail.filename")}
        value={
          renaming ? (
            <div className="flex items-center gap-1.5">
              <Input
                autoFocus
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void submitRename();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    cancelRename();
                  }
                }}
                disabled={renameSubmitting}
                className="h-7 text-xs flex-1 min-w-0"
                maxLength={255}
              />
              <Button
                size="sm"
                variant="default"
                className="h-7 px-2 text-[11px]"
                onClick={() => void submitRename()}
                disabled={renameSubmitting || !renameDraft.trim()}
              >
                {renameSubmitting ? <Loader2 size={12} className="animate-spin" /> : t("attachmentDetail.save")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px]"
                onClick={cancelRename}
                disabled={renameSubmitting}
              >
                {t("attachmentDetail.cancel")}
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <span className="flex-1 min-w-0 break-words">{detail?.filename}</span>
              <button
                type="button"
                className="shrink-0 text-[11px] text-accent-primary hover:underline"
                disabled={detail?.canManage === false}
                onClick={startRename}
              >
                {t("attachmentDetail.rename")}
              </button>
            </div>
          )
        }
      />
      <MetaRow label={t("attachmentDetail.type")} value={<code className="text-[11px]">{detail?.mimeType || "-"}</code>} />
      <MetaRow label={t("attachmentDetail.size")} value={humanSize(detail?.size || 0)} />
      <MetaRow label={t("attachmentDetail.uploadedAt")} value={formatLocalTime(detail?.createdAt || "")} />
      {!embedded && detail?.hash && (
        <MetaRow
          label={t("attachmentDetail.hash")}
          value={
            <code
              className="text-[10px] text-tx-tertiary break-all select-all cursor-pointer"
              title={t("attachmentDetail.hashTitle")}
              onClick={async () => {
                const ok = await copyText(detail.hash || "");
                if (ok) toast.success(t("attachmentDetail.hashCopied"));
              }}
            >
              {detail.hash}
            </code>
          }
        />
      )}
      {!embedded && detail && (
        <MetaRow
          label={t("attachmentDetail.downloadLink")}
          value={
            <a
              href={resolveAttachmentUrl(detail.url)}
              target="_blank"
              rel="noreferrer"
              className="text-accent-primary hover:underline inline-flex items-center gap-1 break-all [overflow-wrap:anywhere]"
            >
              <Download size={11} className="shrink-0" />
              <span>{detail.url}</span>
            </a>
          }
        />
      )}
    </>
  );

  if (!attachmentId) return null;

  return (
    <>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className={cn("fixed inset-0 z-40 bg-zinc-900/40 backdrop-blur-sm", embedded && !expanded && "xl:hidden")}
        onClick={onClose}
      />
      <motion.div
        ref={panelRef}
        tabIndex={-1}
        role={sideColumn ? undefined : "dialog"}
        aria-modal={sideColumn ? undefined : true}
        aria-label={t("attachmentDetail.title")}
        initial={embedded ? false : { x: "100%" }}
        animate={{ x: 0 }}
        exit={{ x: "100%" }}
        transition={embedded ? { duration: 0 } : { type: "spring", bounce: 0, duration: 0.3 }}
        className={cn(
          "fixed right-0 top-0 bottom-0 z-50 bg-app-surface border-l border-app-border shadow-2xl flex flex-col transition-[width] duration-200 outline-none",
          expanded
            ? "w-full sm:w-[90vw] md:w-[90vw]"
            : "w-full sm:w-[480px] md:w-[520px]",
          embedded && !expanded && "xl:relative xl:inset-auto xl:z-auto xl:w-[340px] xl:shrink-0 xl:shadow-none",
        )}
      >
        <div
          className="flex items-center justify-between px-4 py-3 border-b border-app-border shrink-0"
          style={{ paddingTop: "calc(var(--safe-area-top) + 4px)" }}
        >
          <h3 className="text-sm font-semibold text-tx-primary">{t("attachmentDetail.title")}</h3>
          <div className="flex items-center gap-1">
            {extraHeaderActions}
            {detail?.id === attachmentId && <AttachmentOpenWith id={attachmentId} showLabel className="text-xs" />}
            {detail?.id === attachmentId && <PluginInspector resource={{ type: "attachment", id: detail.id }} workspaceId={getCurrentWorkspace()} />}
            <button
              className="hidden sm:inline-flex p-1.5 rounded-md text-tx-tertiary hover:text-tx-primary hover:bg-app-hover"
              onClick={() => setExpanded((v) => !v)}
              title={expanded ? t("attachmentDetail.restoreWidth") : t("attachmentDetail.expandWidth")}
            >
              {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
            <button
              className="p-1.5 rounded-md text-tx-tertiary hover:text-tx-primary hover:bg-app-hover"
              onClick={onClose}
              aria-label={t("attachmentDetail.close")}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <ScrollArea className="flex-1 min-h-0">
          {loading || !detail ? (
            <div className="flex items-center justify-center py-20 text-tx-tertiary">
              <Loader2 size={16} className="animate-spin mr-2" />
              {t("attachmentDetail.loading")}
            </div>
          ) : (
            <div className="p-3 md:p-4 space-y-4 md:space-y-5">
              <div className="rounded-lg border border-app-border bg-app-bg overflow-hidden">
                {renderPreview ? (
                  renderPreview(detail, expanded)
                ) : (
                  <AttachmentPreview
                    url={resolveAttachmentUrl(detail.url)}
                    filename={detail.filename}
                    mimeType={detail.mimeType}
                    size={detail.size}
                    heightClass={expanded ? "min-h-[80vh]" : "min-h-[200px] md:min-h-[500px]"}
                    imgMaxHeightClass={expanded ? "max-h-[80vh]" : "max-h-[240px] md:max-h-[360px]"}
                  />
                )}
              </div>

              {onConvertToNote && isHtmlAttachment(detail) && (
                <button
                  type="button"
                  data-testid="attachment-convert-to-note"
                  onClick={() => onConvertToNote(detail)}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-accent-primary/30 bg-accent-primary/5 px-3 py-2 text-sm font-medium text-accent-primary hover:bg-accent-primary/10"
                >
                  <FileText size={15} />
                  {t("htmlAttachmentNotes.convertOne")}
                </button>
              )}

              <AssetTagEditor key={detail.id} ids={[detail.id]} onChanged={onAfterOrganize} onOpen={onOpenAttachment} />
              <AssetDescription key={`description:${detail.id}`} id={detail.id} />
              {detail.category === "image" && onFindSimilar && <button className="rounded border border-app-border px-3 py-2 text-sm text-accent-primary hover:bg-app-hover" onClick={() => onFindSimilar(detail)}>{t("assetTools.similar")}</button>}

              {isAutoCleanupProtected && (
                <div className="flex items-start gap-2.5 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3 py-2.5">
                  <ShieldCheck size={16} className="mt-0.5 shrink-0 text-emerald-600" />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      <span>{t(isUnknownSource ? "attachmentDetail.unknownSource" : "attachmentDetail.manualUpload")}</span>
                      <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px]">{t("attachmentDetail.protected")}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] leading-4 text-tx-secondary">
                      {t(isUnknownSource ? "attachmentDetail.unknownSourceHint" : "attachmentDetail.protectedHint")}
                    </div>
                  </div>
                </div>
              )}

              {(() => {
                if (isMobile || embedded) {
                  return (
                    <div
                      className={cn(
                        "rounded-xl border overflow-hidden",
                        isImageHostMode
                          ? "border-indigo-500/30 bg-indigo-500/5"
                          : "border-app-border bg-app-bg",
                      )}
                      data-mobile-attachment-section="share"
                    >
                      <button
                        type="button"
                        className="flex w-full items-center gap-2 px-3 py-3 text-left active:bg-app-hover/70"
                        onClick={() => setMobileShareOpen((v) => !v)}
                        aria-expanded={mobileShareOpen}
                      >
                        <Link2
                          size={15}
                          className={cn("shrink-0", isImageHostMode ? "text-indigo-500" : "text-tx-tertiary")}
                        />
                        <div className="min-w-0 flex-1">
                          <div className={cn(
                            "text-xs font-semibold",
                            isImageHostMode ? "text-indigo-600" : "text-tx-primary",
                          )}>
                            {t("attachmentDetail.shareLink")}
                          </div>
                          <div className="mt-0.5 text-[10px] text-tx-tertiary">
                            {t(embedded ? "fileExplorer.shareHint" : detail.externalAccessEnabled === false ? "fileManager.externalDisabled" : "attachmentDetail.publicAccess")}
                          </div>
                        </div>
                        <ChevronDown
                          size={16}
                          className={cn(
                            "shrink-0 text-tx-tertiary transition-transform duration-200",
                            mobileShareOpen && "rotate-180",
                          )}
                        />
                      </button>
                      {mobileShareOpen && (
                        <div className="space-y-2 border-t border-app-border px-3 pb-3 pt-2.5">
                          {renderShareBody()}
                        </div>
                      )}
                    </div>
                  );
                }
                return (
                  <div
                    className={cn(
                      "rounded-lg border p-3 space-y-2",
                      isImageHostMode
                        ? "border-indigo-500/30 bg-indigo-500/5"
                        : "border-app-border bg-app-bg",
                    )}
                  >
                    <div className="flex items-center gap-1.5 text-xs">
                      <Link2
                        size={13}
                        className={isImageHostMode ? "text-indigo-500" : "text-tx-tertiary"}
                      />
                      <span
                        className={cn(
                          "font-semibold",
                          isImageHostMode ? "text-indigo-600" : "text-tx-secondary",
                        )}
                      >
                        {t("attachmentDetail.shareLink")}
                      </span>
                      <span className="text-[10px] text-tx-tertiary ml-auto">
                        {t(detail.externalAccessEnabled === false ? "fileManager.externalDisabled" : "attachmentDetail.publicAccess")}
                      </span>
                    </div>
                    {renderShareBody()}
                  </div>
                );
              })()}

              {isMobile ? (
                <div
                  className="rounded-xl border border-app-border bg-app-bg overflow-hidden"
                  data-mobile-attachment-section="info"
                >
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 px-3 py-3 text-left active:bg-app-hover/70"
                    onClick={() => setMobileInfoOpen((v) => !v)}
                    aria-expanded={mobileInfoOpen}
                  >
                    <FileText size={15} className="shrink-0 text-tx-tertiary" />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-tx-primary">
                        {t("attachmentDetail.fileInfo", { defaultValue: "文件信息" })}
                      </div>
                      <div className="mt-0.5 truncate text-[10px] text-tx-tertiary">
                        {compactMimeLabel(detail.mimeType)} · {humanSize(detail.size)}
                      </div>
                    </div>
                    <ChevronDown
                      size={16}
                      className={cn(
                        "shrink-0 text-tx-tertiary transition-transform duration-200",
                        mobileInfoOpen && "rotate-180",
                      )}
                    />
                  </button>
                  {mobileInfoOpen && (
                    <div className="space-y-2 border-t border-app-border px-3 pb-3 pt-2.5 text-xs">
                      {renderMetadataRows()}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2 text-xs">
                  {renderMetadataRows()}
                </div>
              )}

              {(() => {
                const diagramReferences = detail.diagramReferences ?? [];
                const showNotesSection = detail.references.length > 0 || diagramReferences.length === 0;
                return (
                  <div className="space-y-4">
                    {showNotesSection && (
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <h4 className="text-xs font-semibold text-tx-primary">{t("attachmentDetail.referencedNotes")}</h4>
                          <span className="text-[10px] text-tx-tertiary">{t("attachmentDetail.referenceCount", { count: detail.references.length })}</span>
                        </div>
                        {detail.references.length === 0 ? (
                          <div className="text-xs text-tx-tertiary py-4 text-center border border-dashed border-app-border rounded-md">
                            {t("attachmentDetail.noReferences")}
                          </div>
                        ) : (
                          <ul className="space-y-1">
                            {detail.references.map((ref) => {
                              const clickable = !!onJumpToNote;
                              const Tag = clickable ? "button" : "div";
                              return (
                                <li key={ref.id}>
                                  <Tag
                                    className={cn(
                                      "w-full text-left px-2.5 py-2 rounded-md flex items-center gap-2 group",
                                      clickable && "hover:bg-app-hover cursor-pointer",
                                    )}
                                    onClick={
                                      clickable
                                        ? () => {
                                            onJumpToNote!(ref.id);
                                            onClose();
                                          }
                                        : undefined
                                    }
                                  >
                                    <span className="text-sm">{ref.notebookIcon || "📄"}</span>
                                    <div className="flex-1 min-w-0">
                                      <div className="text-xs text-tx-primary truncate flex items-center gap-1.5">
                                        <span className="truncate">{ref.title || t("attachmentDetail.untitled")}</span>
                                        {ref.isPrimary && (
                                          <span className="shrink-0 text-[9px] px-1 py-px rounded bg-accent-primary/15 text-accent-primary">{t("attachmentDetail.primary")}</span>
                                        )}
                                        {ref.isTrashed === 1 && (
                                          <span className="shrink-0 text-[9px] px-1 py-px rounded bg-orange-500/15 text-orange-600">{t("attachmentDetail.trash")}</span>
                                        )}
                                      </div>
                                      <div className="text-[10px] text-tx-tertiary truncate">
                                        {ref.notebookName || "-"} · {formatLocalTime(ref.updatedAt)}
                                      </div>
                                    </div>
                                    {clickable && (
                                      <ExternalLink size={11} className="text-tx-tertiary group-hover:text-accent-primary shrink-0" />
                                    )}
                                  </Tag>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    )}

                    {diagramReferences.length > 0 && (
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <h4 className="text-xs font-semibold text-tx-primary">{t("attachmentDetail.referencedDiagrams")}</h4>
                          <span className="text-[10px] text-tx-tertiary">{t("attachmentDetail.referenceCount", { count: diagramReferences.length })}</span>
                        </div>
                        <ul className="space-y-1">
                          {diagramReferences.map((diagram) => {
                            const clickable = !!onJumpToDiagram && diagram.isTrashed !== 1;
                            const Tag = clickable ? "button" : "div";
                            const kindLabel = t(
                              diagram.kind === "flowchart"
                                ? "attachmentDetail.diagramKindFlowchart"
                                : "attachmentDetail.diagramKindMindmap",
                            );
                            return (
                              <li key={diagram.id}>
                                <Tag
                                  className={cn(
                                    "w-full text-left px-2.5 py-2 rounded-md flex items-center gap-2 group",
                                    clickable && "hover:bg-app-hover cursor-pointer",
                                  )}
                                  onClick={
                                    clickable
                                      ? () => {
                                          onJumpToDiagram!(diagram.id);
                                          onClose();
                                        }
                                      : undefined
                                  }
                                >
                                  <span className="shrink-0 text-accent-primary">
                                    {diagram.kind === "flowchart" ? <GitBranch size={14} /> : <BrainCircuit size={14} />}
                                  </span>
                                  <div className="flex-1 min-w-0">
                                    <div className="text-xs text-tx-primary truncate flex items-center gap-1.5">
                                      <span className="truncate">{diagram.title || t("attachmentDetail.untitled")}</span>
                                      {diagram.isTrashed === 1 && (
                                        <span className="shrink-0 text-[9px] px-1 py-px rounded bg-orange-500/15 text-orange-600">{t("attachmentDetail.trash")}</span>
                                      )}
                                    </div>
                                    <div className="text-[10px] text-tx-tertiary truncate">
                                      {kindLabel}{diagram.updatedAt ? ` · ${formatLocalTime(diagram.updatedAt)}` : ""}
                                    </div>
                                  </div>
                                  {clickable && (
                                    <ExternalLink size={11} className="text-tx-tertiary group-hover:text-accent-primary shrink-0" />
                                  )}
                                </Tag>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}
                  </div>
                );
              })()}

              <div className="pt-3 border-t border-app-border space-y-2 pb-4" style={{ paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)" }}>
                {detail.canManage && (
                  <div className="space-y-1">
                    <p className="text-xs text-tx-secondary">{t("fileManager.targetFolder")}: {detail.folderName || t("fileManager.unarchived")}</p>
                    <Button variant="outline" size="sm" className="w-full" onClick={() => setMoving(true)}>{t("fileManager.moveFiles")}</Button>
                  </div>
                )}
                <Button
                  variant="default"
                  size="sm"
                  className="w-full"
                  onClick={handleDownload}
                  disabled={downloading}
                >
                  <Download size={14} className="mr-1" />
                  {t("attachmentDetail.downloadFile")}
                </Button>
                <AndroidFileHandOver file={{ url: detail.url, filename: detail.filename, mimeType: detail.mimeType }} />
                {showDelete && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full text-red-500 border-red-500/30 hover:bg-red-500/10 hover:text-red-500 hover:border-red-500/50"
                    onClick={handleDelete}
                  >
                    <Trash2 size={14} className="mr-1" />
                    {t("assetTrash.move")}
                  </Button>
                )}
              </div>
            </div>
          )}
        </ScrollArea>
      </motion.div>
      {moving && detail && (
        <FileMoveDialog
          ids={[detail.id]}
          currentFolderId={detail.folderId}
          onClose={() => setMoving(false)}
          onMoved={(folderId, folderName) => {
            setDetail((prev) => prev?.id === detail.id ? { ...prev, folderId, folderName } : prev);
            onAfterMove?.(detail.id, folderId, folderName);
          }}
        />
      )}
    </>
  );
}

function MetaRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 md:gap-3">
      <span className="shrink-0 w-16 md:w-20 text-tx-tertiary">{label}</span>
      <div className="flex-1 min-w-0 text-tx-primary break-all [overflow-wrap:anywhere]">{value}</div>
    </div>
  );
}
