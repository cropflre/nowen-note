import React, { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X, History, RotateCcw, ChevronLeft, FileText, Loader2, AlertTriangle, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { api } from "@/lib/api";
import { NoteVersion } from "@/types";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { readableError, toast } from "@/lib/toast";
import { MarkdownPreview } from "@/components/MarkdownPreview";
import { normalizeToMarkdown } from "@/lib/contentFormat";
import { formatAppDate } from "@/lib/dateTime";
import { useOverlayEscape } from "@/hooks/useOverlayEscape";

interface VersionHistoryPanelProps {
  noteId: string;
  noteTitle: string;
  onRestore: (note: any) => void;
  onClose: () => void;
}

interface VersionPreviewState {
  version: NoteVersion;
  previewMarkdown: string;
  contentFormatLabel: string;
}

export function versionContentFormatLabel(contentFormat?: string | null): string {
  switch (contentFormat) {
    case "markdown":
      return "Markdown";
    case "tiptap-json":
      return "Rich Text";
    case "html":
      return "HTML";
    default:
      return "Unknown";
  }
}

export function versionToPreviewMarkdown(version: NoteVersion): string {
  const content = version.content || "";
  const contentText = version.contentText || "";

  if ((version.contentFormat || "tiptap-json") === "markdown") {
    return content || contentText;
  }

  try {
    const markdown = normalizeToMarkdown(content, contentText);
    if (version.contentFormat === "tiptap-json" && markdown === content && contentText) {
      return contentText;
    }
    return markdown || contentText || content;
  } catch (e) {
    console.warn("[VersionHistoryPanel] preview conversion failed:", e);
    return contentText || content;
  }
}

export default function VersionHistoryPanel({ noteId, noteTitle, onRestore, onClose }: VersionHistoryPanelProps) {
  const { t } = useTranslation();
  const [versions, setVersions] = useState<NoteVersion[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  /** 没加载到的原因；null 表示没有出错。 */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [previewVersion, setPreviewVersion] = useState<VersionPreviewState | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const selectedVersion = previewVersion?.version || null;

  const closePreview = () => {
    setPreviewVersion(null);
    setConfirmRestore(null);
  };
  // 手机上只放得下一栏：正在看某个版本时先退回列表，再关面板。
  const panelRef = useOverlayEscape<HTMLDivElement>(true, () => {
    if (selectedVersion && window.matchMedia?.("(max-width: 639px)").matches) closePreview();
    else onClose();
  });

  const handleClearAll = async () => {
    if (clearing) return;
    if (total === 0) {
      toast.info(t("versions.clearEmpty"));
      return;
    }
    setClearing(true);
    try {
      const res = await api.clearNoteVersions(noteId);
      setVersions([]);
      setTotal(0);
      setPreviewVersion(null);
      setConfirmClear(false);
      toast.success(t("versions.clearSuccess", { count: res.count }));
    } catch (e: any) {
      console.error("清空版本历史失败:", e);
      toast.error(t("versions.clearFailed") + (e?.message ? `: ${e.message}` : ""));
    } finally {
      setClearing(false);
    }
  };

  const loadVersions = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.getNoteVersions(noteId);
      setVersions(data.versions);
      setTotal(data.total);
    } catch (e) {
      console.error("加载版本历史失败:", e);
      setLoadError(readableError(e instanceof Error ? e.message : ""));
    } finally {
      setLoading(false);
    }
  }, [noteId]);

  useEffect(() => {
    loadVersions();
  }, [loadVersions]);

  // 预览版本内容
  const handlePreview = async (version: NoteVersion) => {
    if (selectedVersion?.id === version.id) {
      setPreviewVersion(null);
      return;
    }
    setPreviewVersion({
      version,
      previewMarkdown: "",
      contentFormatLabel: versionContentFormatLabel(version.contentFormat),
    });
    setLoadingPreview(true);
    try {
      const data = await api.getNoteVersion(noteId, version.id);
      setPreviewVersion({
        version: data,
        previewMarkdown: versionToPreviewMarkdown(data),
        contentFormatLabel: versionContentFormatLabel(data.contentFormat),
      });
    } catch (e) {
      console.error("加载版本内容失败:", e);
      setPreviewVersion({
        version: {
          ...version,
          content: t("versions.loadFailed"),
          contentText: t("versions.loadFailed"),
          contentFormat: "markdown",
        },
        previewMarkdown: t("versions.loadFailed"),
        contentFormatLabel: versionContentFormatLabel(version.contentFormat),
      });
    } finally {
      setLoadingPreview(false);
    }
  };

  // 恢复版本
  const handleRestore = async (versionId: string) => {
    if (restoring) return;
    setRestoring(true);
    try {
      const updated = await api.restoreNoteVersion(noteId, versionId);
      onRestore(updated);
      setConfirmRestore(null);
      onClose();
    } catch (e: any) {
      console.error("恢复版本失败:", e);
      toast.error(t("versions.restoreFailed") + (e?.message ? `: ${e.message}` : ""));
    } finally {
      setRestoring(false);
    }
  };

  const formatTime = (date: string) => {
    // 后端 SQLite datetime('now') 存的是 UTC 字符串但不带 Z 后缀（形如 "2025-04-21 07:30:12"）。
    // 若直接 new Date(date)，浏览器会按本地时区解析，东八区下会多算 8 小时。
    // 统一补 "Z" 让 JS 按 UTC 解析。
    const normalized = /Z$|[+-]\d{2}:?\d{2}$/.test(date) ? date : date.replace(" ", "T") + "Z";
    const d = new Date(normalized);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    const diffMin = Math.floor(diffMs / 60000);
    const diffHour = Math.floor(diffMs / 3600000);
    const diffDay = Math.floor(diffMs / 86400000);

    if (diffMin < 1) return t("versions.justNow");
    if (diffMin < 60) return t("versions.minutesAgo", { n: diffMin });
    if (diffHour < 24) return t("versions.hoursAgo", { n: diffHour });
    if (diffDay < 7) return t("versions.daysAgo", { n: diffDay });
    return formatAppDate(d, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  };

  const changeTypeLabels: Record<string, { labelKey: string; color: string }> = {
    edit: { labelKey: "versions.typeEdit", color: "bg-blue-500/10 text-blue-600" },
    restore: { labelKey: "versions.typeRestore", color: "bg-amber-500/10 text-amber-600" },
    comment: { labelKey: "versions.typeComment", color: "bg-green-500/10 text-green-600" },
    guest_edit: { labelKey: "versions.typeGuestEdit", color: "bg-violet-500/10 text-violet-600" },
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/60 backdrop-blur-sm" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <motion.div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t("versions.title")}
        initial={{ opacity: 0, scale: 0.95, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95 }}
        transition={{ duration: 0.2 }}
        className="w-full max-w-2xl mx-4 bg-app-elevated outline-none rounded-xl shadow-2xl border border-app-border overflow-hidden max-h-[85vh] flex flex-col"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-app-border">
          <div className="flex items-center gap-2.5 min-w-0 flex-1 mr-3">
            <div className="w-8 h-8 rounded-lg bg-violet-500/10 flex items-center justify-center flex-shrink-0">
              <History size={16} className="text-violet-500" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-tx-primary">{t("versions.title")}</h2>
              <p className="text-[11px] text-tx-tertiary truncate">
                {noteTitle} · {t("versions.countLabel", { count: total })}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 flex-shrink-0">
            {total > 0 && (
              confirmClear ? (
                <div className="flex items-center gap-1.5 mr-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirmClear(false)}
                    disabled={clearing}
                    className="h-7 text-xs"
                  >
                    {t("versions.cancel")}
                  </Button>
                  <Button
                    size="sm"
                    onClick={handleClearAll}
                    disabled={clearing}
                    className="h-7 text-xs bg-red-500 hover:bg-red-600 text-white"
                  >
                    {clearing ? <Loader2 size={12} className="animate-spin mr-1" /> : <Trash2 size={12} className="mr-1" />}
                    {t("versions.clearConfirmTitle")}
                  </Button>
                </div>
              ) : (
                <button
                  onClick={() => setConfirmClear(true)}
                  title={t("versions.clear")}
                  className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-tx-tertiary hover:text-red-500 hover:bg-red-500/10 transition-colors"
                >
                  <Trash2 size={13} />
                  <span>{t("versions.clear")}</span>
                </button>
              )
            )}
            <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-app-hover text-tx-tertiary hover:text-tx-secondary transition-colors">
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="flex flex-1 overflow-hidden min-h-0">
          {/* 版本列表 */}
          <div className={cn("w-full sm:w-1/2 sm:border-r border-app-border flex flex-col", selectedVersion && "hidden sm:flex")}>
            <ScrollArea className="flex-1">
              <div className="py-2">
                {loading ? (
                  <div className="flex items-center justify-center py-12">
                    <Loader2 size={20} className="animate-spin text-tx-tertiary" />
                  </div>
                ) : loadError !== null ? (
                  <div className="px-4 py-12 text-center" role="alert">
                    <AlertTriangle size={24} className="mx-auto mb-2 text-amber-500" />
                    <p className="text-xs text-tx-secondary">{t("versions.loadFailed")}</p>
                    {loadError && <p className="mt-0.5 text-[11px] text-tx-tertiary break-words">{loadError}</p>}
                    <Button size="sm" variant="outline" onClick={() => void loadVersions()} className="mt-3 h-8 text-xs">{t("versions.retry")}</Button>
                  </div>
                ) : versions.length === 0 ? (
                  <div className="text-center py-12">
                    <History size={28} className="mx-auto mb-2 text-tx-tertiary/30" />
                    <p className="text-xs text-tx-tertiary">{t("versions.empty")}</p>
                    <p className="text-[10px] text-tx-tertiary/60 mt-0.5">{t("versions.emptyHint")}</p>
                  </div>
                ) : (
                  versions.map((v) => {
                    const ct = changeTypeLabels[v.changeType] || changeTypeLabels.edit;
                    return (
                      <button
                        key={v.id}
                        onClick={() => handlePreview(v)}
                        className={cn(
                          "w-full text-left px-4 py-3 transition-colors border-b border-app-border/50 hover:bg-app-hover",
                          selectedVersion?.id === v.id && "bg-accent-primary/5"
                        )}
                      >
                        <div className="flex items-center gap-2 mb-0.5">
                          <span className={cn("px-1.5 py-0.5 text-[9px] rounded font-medium flex-shrink-0", ct.color)}>
                            {t(ct.labelKey)}
                          </span>
                          <span className="text-[10px] text-tx-tertiary flex-shrink-0">v{v.version}</span>
                          <span className="text-[10px] text-tx-tertiary/60 ml-auto flex-shrink-0">{formatTime(v.createdAt)}</span>
                        </div>
                        <p className="text-xs text-tx-secondary truncate">{v.title || t("versions.noTitle")}</p>
                        {v.changeSummary && (
                          <p className="text-[10px] text-tx-tertiary mt-0.5 truncate">{v.changeSummary}</p>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </ScrollArea>
          </div>

          {/* 预览区域 */}
          <div className={cn("w-full sm:w-1/2 min-w-0 flex flex-col", !selectedVersion && "hidden sm:flex")}>
            {selectedVersion ? (
              <>
                <div className="px-4 py-3 border-b border-app-border bg-app-bg/50">
                  <div className="flex items-center justify-between gap-2">
                    <button onClick={closePreview} aria-label={t("common.back")} title={t("common.back")} className="-ml-2 p-1.5 rounded-lg text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary sm:hidden">
                      <ChevronLeft size={18} />
                    </button>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-tx-primary truncate">{selectedVersion.title}</p>
                      <div className="mt-1 flex items-center gap-1.5 text-[10px] text-tx-tertiary">
                        <span>
                          {t("versions.versionLabel", { version: selectedVersion.version })} · {formatTime(selectedVersion.createdAt)}
                        </span>
                        <span className="rounded bg-app-hover px-1.5 py-0.5 text-[9px] font-medium text-tx-secondary">
                          {previewVersion?.contentFormatLabel || versionContentFormatLabel(selectedVersion.contentFormat)}
                        </span>
                      </div>
                    </div>
                    {confirmRestore === selectedVersion.id ? (
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirmRestore(null)}
                          className="h-7 text-xs"
                        >
                          {t("versions.cancel")}
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => handleRestore(selectedVersion.id)}
                          disabled={restoring}
                          className="h-7 text-xs bg-amber-500 hover:bg-amber-600 text-white"
                        >
                          {restoring ? <Loader2 size={12} className="animate-spin mr-1" /> : <RotateCcw size={12} className="mr-1" />}
                          {t("versions.restoreConfirm")}
                        </Button>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmRestore(selectedVersion.id)}
                        className="h-7 text-xs text-amber-600 hover:bg-amber-500/10 flex-shrink-0"
                      >
                        <RotateCcw size={12} className="mr-1" />
                        {t("versions.restore")}
                      </Button>
                    )}
                  </div>
                </div>
                <ScrollArea className="flex-1">
                  <div className="min-h-[240px]">
                    {loadingPreview ? (
                      <div className="flex items-center justify-center py-8">
                        <Loader2 size={16} className="animate-spin text-tx-tertiary" />
                      </div>
                    ) : previewVersion?.previewMarkdown?.trim() ? (
                      <MarkdownPreview
                        markdown={previewVersion.previewMarkdown}
                        compact
                        className="min-h-[240px] break-words"
                      />
                    ) : (
                      <div className="flex min-h-[240px] items-center justify-center px-4 py-8 text-xs text-tx-tertiary">
                        {t("versions.emptyContent")}
                      </div>
                    )}
                  </div>
                </ScrollArea>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center">
                <div className="text-center">
                  <FileText size={28} className="mx-auto mb-2 text-tx-tertiary/30" />
                  <p className="text-xs text-tx-tertiary">{t("versions.selectHint")}</p>
                </div>
              </div>
            )}
          </div>
        </div>
      </motion.div>
    </div>
  );
}
