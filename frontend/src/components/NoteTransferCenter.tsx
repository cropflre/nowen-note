import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Folder,
  Loader2,
  MoveRight,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { getCurrentWorkspace } from "@/lib/api.impl";
import {
  noteTransferApi,
  type NoteTransferMode,
  type NoteTransferPayload,
  type NoteTransferPreview,
  type NoteTransferResult,
  type TransferNote,
  type TransferNotebook,
  type TransferSpace,
} from "@/lib/noteTransferApi";
import { isMobileLocalMode, MOBILE_LOCAL_MODE_CHANGED_EVENT } from "@/lib/mobileLocalMode";
import { useOverlayEscape } from "@/hooks/useOverlayEscape";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

function translateTransferIssue(t: TFunction, message: string, code?: string): string {
  const warnings: Record<string, string> = {
    "将保留所选目录及全部子目录，同名目录会单独新建，不会合并或覆盖": "preserveFolders",
    "分享、评论、历史版本、ACL、任务和提醒不会随笔记转移": "omittedFeatures",
    "仅本机模式无法跨空间转移": "localOnly",
    "服务端响应无效，请检查登录状态": "invalidResponse",
    "无法确认转移结果，请先核对目标空间": "unconfirmedResult",
  };
  if (Object.hasOwn(warnings, message)) return t(`noteTransfer.${warnings[message]}`);
  const templates: Array<[RegExp, string, string]> = [
    [/^未选择复制附件，(\d+) 个附件引用可能在目标空间不可用$/, "attachmentsNotCopied", "count"],
    [/^检测到 (\d+) 个指向本批次外笔记的链接，目标中将保留原链接$/, "externalLinks", "count"],
    [/^有 (\d+) 个附件文件缺失或不可读取，复制时将跳过并在结果中报告$/, "missingCopyAttachments", "count"],
    [/^有 (\d+) 个附件文件缺失或不可读取；为避免数据丢失，移动已阻止$/, "missingMoveAttachments", "count"],
    [/^附件文件缺失或不可读取：(.+)$/, "missingAttachment", "name"],
    [/^目标附件写入后校验失败：(.+)$/, "verifyAttachment", "name"],
    [/^目录“(.+)”设有密码，请先解锁$/, "unlockNamedFolder", "name"],
    [/^单次最多转移 (\d+) 篇笔记$/, "maxNotes", "count"],
    [/^单次最多转移 (\d+) 个目录和笔记，请分批选择$/, "maxItems", "count"],
  ];
  for (const [pattern, key, variable] of templates) {
    const matched = message.match(pattern);
    if (matched) return t(`noteTransfer.${key}`, { [variable]: matched[1] });
  }
  return code ? t(`noteTransfer.errors.${code}`, { defaultValue: message }) : message;
}

function normalizeWorkspaceId(value: string | null | undefined): string | null {
  return !value || value === "personal" ? null : value;
}

function workspaceKey(value: string | null): string {
  return value || "personal";
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function isMainAppRoute(): boolean {
  if (typeof window === "undefined") return false;
  return !/^\/(?:share|public|notebook-share|login)(?:\/|$)/.test(window.location.pathname);
}

export default function NoteTransferCenter() {
  const { t } = useTranslation();
  const spaceName = (space: TransferSpace) => space.id === "personal" ? t("noteTransfer.personalSpace") : space.name;
  const [authenticated, setAuthenticated] = useState(() =>
    typeof localStorage !== "undefined" && !!localStorage.getItem("nowen-token"),
  );
  const [byFolder, setByFolder] = useState(false);
  const [open, setOpen] = useState(false);
  const [spaces, setSpaces] = useState<TransferSpace[]>([]);
  const [sourceWorkspaceId, setSourceWorkspaceId] = useState<string | null>(() =>
    normalizeWorkspaceId(getCurrentWorkspace()),
  );
  const [targetWorkspaceId, setTargetWorkspaceId] = useState<string | null>(null);
  const [sourceNotes, setSourceNotes] = useState<TransferNote[]>([]);
  const [sourceNotebooks, setSourceNotebooks] = useState<TransferNotebook[]>([]);
  const [targetNotebooks, setTargetNotebooks] = useState<TransferNotebook[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [targetNotebookId, setTargetNotebookId] = useState("");
  const [mode, setMode] = useState<NoteTransferMode>("copy");
  const [includeAttachments, setIncludeAttachments] = useState(true);
  const [includeTags, setIncludeTags] = useState(true);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [preview, setPreview] = useState<NoteTransferPreview | null>(null);
  const [result, setResult] = useState<NoteTransferResult | null>(null);
  const [error, setError] = useState<{ message: string; code?: string; key?: string } | null>(null);

  const panelRef = useOverlayEscape<HTMLDivElement>(open, () => { if (!executing && !previewing) setOpen(false); });
  const requestId = useRef(0);
  const selectedTarget = useRef<string | null>(null);
  const feedback = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (preview || error || result) feedback.current?.scrollIntoView?.({ block: "nearest" });
  }, [preview, error, result]);

  const busy = loading || previewing || executing;

  const openDialog = useCallback((event?: Event) => {
    const detail = (event as CustomEvent | undefined)?.detail;
    const notebookId = detail?.notebookId;
    if (isMobileLocalMode()) {
      toast.warning(t("noteTransfer.switchAccount"));
      return;
    }
    if (!localStorage.getItem("nowen-token")) {
      toast.warning(t("noteTransfer.signIn"));
      return;
    }
    selectedTarget.current = null;
    setAuthenticated(true);
    setSourceWorkspaceId(normalizeWorkspaceId(notebookId ? detail.workspaceId : getCurrentWorkspace()));
    setByFolder(!!notebookId);
    setSelectedIds(new Set(notebookId ? [notebookId] : []));
    setMode("copy");
    setIncludeAttachments(true);
    setIncludeTags(true);
    setAdvancedOpen(false);
    setQuery("");
    setPreview(null);
    setResult(null);
    setOpen(true);
  }, [t]);

  useEffect(() => {
    const reconcileAuth = () => {
      setAuthenticated(!!localStorage.getItem("nowen-token"));
      setOpen(false);
    };
    const onWorkspaceChanged = (event: Event) => {
      if ((event as CustomEvent).detail?.reason !== "note-transfer") setOpen(false);
    };
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === "nowen-token") reconcileAuth();
    };
    window.addEventListener(MOBILE_LOCAL_MODE_CHANGED_EVENT, reconcileAuth);
    window.addEventListener("storage", onStorage);
    window.addEventListener("nowen:token-changed", reconcileAuth);
    window.addEventListener("nowen:workspace-changed", onWorkspaceChanged);
    window.addEventListener("nowen:open-note-transfer", openDialog);
    return () => {
      window.removeEventListener(MOBILE_LOCAL_MODE_CHANGED_EVENT, reconcileAuth);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("nowen:token-changed", reconcileAuth);
      window.removeEventListener("nowen:workspace-changed", onWorkspaceChanged);
      window.removeEventListener("nowen:open-note-transfer", openDialog);
    };
  }, [openDialog]);

  const loadTarget = useCallback(async (id: string | null, folders: boolean, current: number) => {
    const notebooks = (await noteTransferApi.listNotebooks(id)).filter(n => n.canCreate);
    if (requestId.current !== current) return;
    setTargetNotebooks(notebooks);
    setTargetNotebookId(folders ? "" : notebooks[0]?.id || "");
  }, []);

  useEffect(() => {
    if (!open) return;
    const current = ++requestId.current;
    setLoading(true);
    setError(null);
    setSpaces([]);
    setSourceNotes([]);
    setSourceNotebooks([]);
    setTargetNotebooks([]);
    setTargetNotebookId("");
    void (async () => {
      const [list, notebooks, notes] = await Promise.all([
        noteTransferApi.listSpaces(), noteTransferApi.listNotebooks(sourceWorkspaceId),
        byFolder ? [] : noteTransferApi.listNotes(sourceWorkspaceId),
      ]);
      if (requestId.current !== current) return;
      const options = list.filter(space => (space.id === "personal") === !!sourceWorkspaceId);
      const target = options.find(space => space.id === selectedTarget.current) ?? options[0];
      const targetId = normalizeWorkspaceId(target?.id);
      setSpaces(list);
      setTargetWorkspaceId(targetId);
      setSourceNotes(notes.filter(note => !note.isTrashed)
        .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))));
      setSourceNotebooks(notebooks);
      if (byFolder) setSelectedIds(ids => new Set(notebooks.filter(n => n.canTransfer && ids.has(n.id)).map(n => n.id)));
      if (target) await loadTarget(targetId, byFolder, current);
    })().catch(err => {
      if (requestId.current === current) setError(err?.message ? { message: err.message, code: err.code } : { message: "", key: "noteTransfer.loadFailed" });
    }).finally(() => {
      if (requestId.current === current) setLoading(false);
    });
    return () => { requestId.current++; };
  }, [open, sourceWorkspaceId, byFolder, loadTarget]);

  useEffect(() => {
    setPreview(null);
    setResult(null);
    setError(null);
  }, [selectedIds, targetWorkspaceId, targetNotebookId, mode, includeAttachments, includeTags, byFolder]);

  const sourceNotebookNames = useMemo(
    () => new Map(sourceNotebooks.map(n => [n.id, n.path])), [sourceNotebooks],
  );
  const needle = query.trim().toLowerCase();
  const filteredNotes = sourceNotes.filter(note =>
    !needle || `${note.title} ${sourceNotebookNames.get(note.notebookId) || ""}`.toLowerCase().includes(needle));
  const filteredFolders = sourceNotebooks.filter(n => n.path.toLowerCase().includes(needle));
  const targetOptions = spaces.filter(space => (space.id === "personal") === !!sourceWorkspaceId);
  const hasTarget = targetOptions.some(space => space.id === workspaceKey(targetWorkspaceId));
  const visible = byFolder
    ? filteredFolders.filter(n => n.canTransfer && !n.ancestorIds.some(id => selectedIds.has(id))).map(n => n.id)
    : filteredNotes.filter(note => !note.isLocked || mode === "copy").map(note => note.id);
  const allSelected = visible.length > 0 && visible.every(id => selectedIds.has(id));
  const toggleSelection = (ids: string[]) => {
    const next = new Set(selectedIds);
    const remove = ids.every(id => next.has(id));
    for (const id of ids) {
      if (remove) next.delete(id);
      else next.add(id);
    }
    if (byFolder) {
      for (const n of sourceNotebooks) {
        if (n.ancestorIds.some(id => next.has(id))) next.delete(n.id);
      }
    }
    setSelectedIds(next);
  };

  const payload: NoteTransferPayload = {
    sourceNoteIds: byFolder ? [] : Array.from(selectedIds),
    sourceNotebookIds: byFolder ? Array.from(selectedIds) : undefined,
    targetWorkspaceId, targetNotebookId, mode, includeAttachments, includeTags,
  };

  const handleTargetWorkspaceChange = async (value: string) => {
    const next = normalizeWorkspaceId(value);
    const current = ++requestId.current;
    selectedTarget.current = value;
    setTargetWorkspaceId(next);
    setTargetNotebookId("");
    setTargetNotebooks([]);
    setLoading(true);
    try {
      await loadTarget(next, byFolder, current);
    } catch (err: any) {
      if (requestId.current === current) setError(err?.message ? { message: err.message, code: err.code } : { message: "", key: "noteTransfer.loadTargetFailed" });
    } finally {
      if (requestId.current === current) setLoading(false);
    }
  };

  const handlePreview = async () => {
    const current = requestId.current;
    setPreview(null);
    setPreviewing(true);
    setError(null);
    setResult(null);
    try {
      const next = await noteTransferApi.preview(payload);
      if (requestId.current !== current) return;
      if (byFolder && !next.folderRevision) { setError({ message: "", key: "noteTransfer.upgradeServer" }); return; }
      setPreview(next);
      if (next.canExecute) toast.success(t("noteTransfer.previewPassedToast"));
      else toast.warning(t("noteTransfer.previewBlockedToast"));
    } catch (err: any) {
      if (requestId.current === current) setError(err?.message ? { message: err.message, code: err.code } : { message: "", key: "noteTransfer.previewFailed" });
    } finally {
      setPreviewing(false);
    }
  };

  const handleExecute = async () => {
    if (!preview?.canExecute) return;
    if (mode === "move") {
      const confirmed = window.confirm(
        t(byFolder ? "noteTransfer.moveFoldersConfirm" : "noteTransfer.moveNotesConfirm", {
          destination: (() => {
            const target = targetOptions.find(space => space.id === workspaceKey(targetWorkspaceId));
            return target ? spaceName(target) : "";
          })(),
          folderCount: preview.notebookCount,
          noteCount: preview.noteCount,
        }),
      );
      if (!confirmed) return;
    }
    const current = requestId.current;
    setExecuting(true);
    setError(null);
    try {
      const completed = await noteTransferApi.execute({
        ...payload,
        expectedVersions: preview.sourceVersions,
        expectedFolderRevision: preview.folderRevision,
      });
      if (requestId.current !== current) return;
      setPreview(null);
      setResult(completed);
      toast.success(t("noteTransfer.completedToast"));
      window.dispatchEvent(new CustomEvent("nowen:note-transfer-complete", { detail: completed }));
    } catch (err: any) {
      if (requestId.current !== current) return;
      setError(err?.message ? { message: err.message, code: err.code } : { message: "", key: "noteTransfer.executeFailed" });
      setPreview(null);
    } finally {
      setExecuting(false);
    }
  };

  if (!authenticated || !isMainAppRoute() || typeof document === "undefined") return null;

  const canPreview = !busy && !result && selectedIds.size > 0 && hasTarget && (byFolder || !!targetNotebookId);
  const canSwap = !busy && !result && hasTarget && spaces.length > 1;
  const currentStep: 1 | 2 | 3 = result ? 3 : preview?.canExecute ? 3 : selectedIds.size > 0 ? 2 : 1;
  const advancedSummary = includeAttachments && includeTags
    ? t("noteTransfer.includeBoth")
    : includeAttachments
      ? t("noteTransfer.attachmentsOnly")
      : includeTags
        ? t("noteTransfer.tagsOnly")
        : t("noteTransfer.contentOnly");

  const handleSwapSpaces = () => {
    if (!canSwap) return;
    selectedTarget.current = workspaceKey(sourceWorkspaceId);
    setSelectedIds(new Set());
    setQuery("");
    setSourceWorkspaceId(targetWorkspaceId);
  };

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => openDialog()}
          className="group fixed right-4 z-40 inline-flex h-10 items-center gap-2 rounded-full border border-app-border/90 bg-app-elevated/95 px-3.5 text-xs font-medium text-tx-secondary shadow-lg backdrop-blur-md transition-all duration-200 hover:-translate-y-0.5 hover:border-accent-primary/45 hover:text-accent-primary hover:shadow-xl active:scale-95 max-md:h-11 max-md:w-11 max-md:justify-center max-md:px-0"
          style={{ bottom: "calc(var(--safe-area-bottom, 0px) + 5.25rem)" }}
          data-note-transfer-trigger=""
          title={t("noteTransfer.triggerTitle")}
          aria-label={t("noteTransfer.triggerLabel")}
        >
          <ArrowLeftRight size={15} className="transition-transform duration-300 group-hover:rotate-180" />
          <span className="max-md:hidden">{t("noteTransfer.triggerShort")}</span>
        </button>
      )}

      {open && createPortal(
        <div
          className="fixed inset-0 z-[140] flex items-center justify-center bg-black/45 p-3 backdrop-blur-sm animate-nowen-fade-in"
          data-swipe-blocker=""
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !executing && !previewing) setOpen(false);
          }}
        >
          <div ref={panelRef} tabIndex={-1} role="dialog" aria-modal aria-label={t("noteTransfer.dialogTitle")} className="flex max-h-[90dvh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-app-border/90 bg-app-elevated shadow-2xl outline-none animate-nowen-rise-in">
            {/* 顶部精简标题栏 */}
            <header className="relative flex shrink-0 items-center gap-3 px-5 pb-3 pt-4">
              <div
                className={cn(
                  "flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl transition-all duration-300",
                  mode === "move"
                    ? "bg-amber-500/15 text-amber-600 shadow-sm shadow-amber-500/10 dark:text-amber-400"
                    : "bg-accent-primary/12 text-accent-primary shadow-sm shadow-accent-primary/10",
                )}
              >
                <ArrowLeftRight size={18} className={cn("transition-transform duration-300", mode === "move" && "rotate-180")} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <h2 className="text-[15px] font-semibold tracking-tight text-tx-primary">{t("noteTransfer.dialogTitle")}</h2>
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors duration-200",
                      mode === "move"
                        ? "bg-amber-500/12 text-amber-600 dark:text-amber-400"
                        : "bg-accent-primary/10 text-accent-primary",
                    )}
                  >
                    {mode === "move" ? t("noteTransfer.movingMode") : t("noteTransfer.copyMode")}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-tx-tertiary">{t("noteTransfer.subtitle")}</p>
              </div>
              <button
                type="button"
                disabled={executing || previewing}
                onClick={() => setOpen(false)}
                className="group rounded-full p-2 text-tx-tertiary transition-all duration-200 hover:bg-app-hover hover:text-tx-primary active:scale-90 disabled:opacity-40"
                aria-label={t("noteTransfer.close")}
              >
                <X size={17} className="transition-transform duration-200 group-hover:rotate-90" />
              </button>
            </header>

            <fieldset disabled={busy || !!result} className="contents">
              {/* 顶部“从哪 → 去哪”直觉传送带 */}
              <div className="shrink-0 px-5 pb-3">
                <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 rounded-2xl border border-app-border/80 bg-app-surface/75 p-2 shadow-inner">
                  <div className="flex min-w-0 items-center gap-2 rounded-xl bg-app-elevated/90 px-2.5 py-1.5 shadow-sm ring-1 ring-app-border/50 transition-all focus-within:ring-accent-primary/50">
                    <span className="shrink-0 rounded-md bg-app-surface px-1.5 py-0.5 text-[10px] font-medium text-tx-tertiary">{t("noteTransfer.from")}</span>
                    <select
                      aria-label={t("noteTransfer.sourceSpace")}
                      value={workspaceKey(sourceWorkspaceId)}
                      onChange={(event) => {
                        setSelectedIds(new Set());
                        setQuery("");
                        selectedTarget.current = null;
                        setSourceWorkspaceId(normalizeWorkspaceId(event.target.value));
                      }}
                      disabled={loading || executing}
                      className="h-6 min-w-0 flex-1 bg-transparent text-xs font-medium text-tx-primary outline-none"
                    >
                      {spaces.map((space) => (
                        <option key={space.id} value={space.id}>{space.icon || ""} {spaceName(space)}</option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={handleSwapSpaces}
                    disabled={!canSwap}
                    title={canSwap ? t("noteTransfer.swapTitle") : t("noteTransfer.direction")}
                    aria-label={t("noteTransfer.swapTitle")}
                    className={cn(
                      "group flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-all duration-300",
                      mode === "move"
                        ? "border-amber-500/35 bg-amber-500/12 text-amber-600 dark:text-amber-400"
                        : "border-accent-primary/30 bg-accent-primary/10 text-accent-primary",
                      canSwap ? "cursor-pointer hover:scale-110 active:scale-95" : "cursor-default opacity-70",
                    )}
                  >
                    {canSwap
                      ? <ArrowLeftRight size={14} className="transition-transform duration-300 group-hover:rotate-180" />
                      : <ArrowRight size={14} />}
                  </button>

                  <div className="flex min-w-0 items-center gap-2 rounded-xl bg-app-elevated/90 px-2.5 py-1.5 shadow-sm ring-1 ring-app-border/50 transition-all focus-within:ring-accent-primary/50">
                    <span className="shrink-0 rounded-md bg-app-surface px-1.5 py-0.5 text-[10px] font-medium text-tx-tertiary">{t("noteTransfer.to")}</span>
                    <select
                      aria-label={t("noteTransfer.targetSpace")}
                      value={workspaceKey(targetWorkspaceId)}
                      onChange={(event) => void handleTargetWorkspaceChange(event.target.value)}
                      disabled={loading || executing}
                      className="h-6 min-w-0 flex-1 bg-transparent text-xs font-medium text-tx-primary outline-none"
                    >
                      {!targetOptions.length && <option value="">{t("noteTransfer.noTeamSpaces")}</option>}
                      {targetOptions.map((space) => (
                        <option key={space.id} value={space.id}>{space.icon || ""} {spaceName(space)}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* 主内容双栏：左挑内容，右定规则 */}
              <div className="grid min-h-0 min-w-0 flex-1 overflow-y-auto border-t border-app-border/70 md:overflow-hidden md:grid-cols-[minmax(0,1.2fr)_minmax(290px,0.8fr)]">
                {/* 左侧：选要搬什么 */}
                <section className="flex h-[46dvh] min-h-[290px] min-w-0 flex-col border-b border-app-border/70 md:h-auto md:min-h-0 md:border-b-0 md:border-r">
                  <div className="space-y-2 px-4 pb-2.5 pt-3">
                    <div className="flex items-center gap-2">
                      <div className="inline-grid shrink-0 grid-cols-2 rounded-full border border-app-border/80 bg-app-surface p-0.5">
                        {[false, true].map(folders => (
                          <button
                            key={String(folders)}
                            type="button"
                            aria-pressed={folders === byFolder}
                            onClick={() => {
                              if (folders === byFolder) return;
                              setSelectedIds(new Set());
                              setQuery("");
                              setByFolder(folders);
                            }}
                            className={cn(
                              "flex h-7 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-medium transition-all duration-200 active:scale-95",
                              folders === byFolder
                                ? "bg-app-elevated text-accent-primary shadow-sm"
                                : "text-tx-secondary hover:text-tx-primary",
                            )}
                          >
                            {folders ? <Folder size={13} /> : <FileText size={13} />}
                            {folders ? t("noteTransfer.byFolder") : t("noteTransfer.byNote")}
                          </button>
                        ))}
                      </div>

                      <div className="relative min-w-0 flex-1">
                        <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-tx-tertiary" />
                        <input
                          value={query}
                          onChange={(event) => setQuery(event.target.value)}
                          placeholder={byFolder ? t("noteTransfer.searchFolders") : t("noteTransfer.searchNotes")}
                          className="h-8 w-full rounded-full border border-app-border/80 bg-app-surface pl-8 pr-7 text-xs text-tx-primary outline-none transition-all placeholder:text-tx-tertiary focus:border-accent-primary/60 focus:bg-app-elevated"
                        />
                        {query && (
                          <button
                            type="button"
                            onClick={() => setQuery("")}
                            aria-label={t("noteTransfer.clearSearch")}
                            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
                          >
                            <X size={12} />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between px-1 text-[11px]">
                      <div className="flex items-center gap-1.5 text-tx-tertiary">
                        {selectedIds.size > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-accent-primary/12 px-2 py-0.5 font-medium text-accent-primary animate-nowen-tree-reveal">
                            <Sparkles size={10} />
                            {t(byFolder ? "noteTransfer.selectedFolders" : "noteTransfer.selectedNotes", { count: selectedIds.size })}
                          </span>
                        ) : (
                          <span>{t("noteTransfer.selectContent")}</span>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={!visible.length}
                        onClick={() => toggleSelection(visible)}
                        className="rounded-full px-2 py-0.5 text-[11px] font-medium text-accent-primary transition-colors hover:bg-accent-primary/10 disabled:opacity-35"
                      >
                        {allSelected ? t("noteTransfer.deselectAll") : t("noteTransfer.selectAll")}
                      </button>
                    </div>
                  </div>

                  <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
                    {loading ? (
                      <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 text-xs text-tx-tertiary">
                        <Loader2 size={18} className="animate-spin text-accent-primary" />
                        <span>{t("noteTransfer.loading")}</span>
                      </div>
                    ) : byFolder ? (
                      filteredFolders.length === 0 ? (
                        <div className="flex h-full min-h-40 flex-col items-center justify-center gap-1.5 text-xs text-tx-tertiary">
                          <Folder size={22} className="opacity-35" />
                          <span>{t("noteTransfer.noMatchingFolders")}</span>
                        </div>
                      ) : filteredFolders.map(folder => {
                        const inherited = folder.ancestorIds.some(id => selectedIds.has(id));
                        const checked = inherited || selectedIds.has(folder.id);
                        const depth = Math.min(5, folder.ancestorIds.length);
                        return (
                          <label
                            key={folder.id}
                            style={{ marginLeft: depth * 14 }}
                            title={folder.path}
                            className={cn(
                              "group mb-1 flex items-center gap-2.5 rounded-xl border px-3 py-2 text-xs transition-all duration-150",
                              checked
                                ? "border-accent-primary/35 bg-accent-primary/[0.08] shadow-sm shadow-accent-primary/5"
                                : "border-transparent hover:bg-app-hover/80",
                              !folder.canTransfer
                                ? "opacity-55"
                                : inherited
                                  ? "text-tx-secondary"
                                  : "cursor-pointer active:scale-[0.99]",
                            )}
                          >
                            <input
                              type="checkbox"
                              aria-label={folder.path}
                              checked={checked}
                              disabled={inherited || !folder.canTransfer}
                              onChange={() => toggleSelection([folder.id])}
                              className="sr-only"
                            />
                            <span
                              aria-hidden="true"
                              className={cn(
                                "flex h-4 w-4 shrink-0 items-center justify-center rounded-md border transition-all duration-200",
                                checked
                                  ? inherited
                                    ? "border-accent-primary/40 bg-accent-primary/40 text-white"
                                    : "scale-105 border-accent-primary bg-accent-primary text-white shadow-sm"
                                  : "border-app-border bg-app-surface group-hover:border-accent-primary/50",
                              )}
                            >
                              {checked && <Check size={11} strokeWidth={3} />}
                            </span>
                            <Folder
                              size={15}
                              className={cn(
                                "shrink-0 transition-transform duration-200",
                                checked ? "scale-110 text-accent-primary" : "text-accent-primary/75 group-hover:scale-105",
                              )}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-medium text-tx-primary">{folder.name}</span>
                              {needle && folder.name !== folder.path && (
                                <span className="mt-0.5 block truncate text-[10px] text-tx-tertiary">{folder.path}</span>
                              )}
                            </span>
                            <span
                              className={cn(
                                "shrink-0 rounded-full px-2 py-0.5 text-[10px] tabular-nums",
                                !folder.canTransfer
                                  ? "bg-amber-500/10 text-amber-600 dark:text-amber-400"
                                  : inherited
                                    ? "bg-accent-primary/10 text-accent-primary"
                                    : "bg-app-surface text-tx-tertiary",
                              )}
                            >
                              {!folder.canTransfer ? t("noteTransfer.restricted") : inherited ? t("noteTransfer.inherited") : t("noteTransfer.noteCount", { count: folder.noteCount })}
                            </span>
                          </label>
                        );
                      })
                    ) : filteredNotes.length === 0 ? (
                      <div className="flex h-full min-h-40 flex-col items-center justify-center gap-1.5 text-xs text-tx-tertiary">
                        <FileText size={22} className="opacity-35" />
                        <span>{t("noteTransfer.noNotes")}</span>
                      </div>
                    ) : filteredNotes.map((note) => {
                      const checked = selectedIds.has(note.id);
                      const lockedInMove = note.isLocked === 1 && mode === "move";
                      return (
                        <label
                          key={note.id}
                          className={cn(
                            "group mb-1 flex items-center gap-2.5 rounded-xl border px-3 py-2 transition-all duration-150",
                            checked
                              ? "border-accent-primary/35 bg-accent-primary/[0.08] shadow-sm shadow-accent-primary/5"
                              : "border-transparent hover:bg-app-hover/80",
                            lockedInMove ? "cursor-not-allowed opacity-50" : "cursor-pointer active:scale-[0.99]",
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={lockedInMove}
                            onChange={() => toggleSelection([note.id])}
                            className="sr-only"
                          />
                          <span
                            aria-hidden="true"
                            className={cn(
                              "flex h-4 w-4 shrink-0 items-center justify-center rounded-md border transition-all duration-200",
                              checked
                                ? "scale-105 border-accent-primary bg-accent-primary text-white shadow-sm"
                                : "border-app-border bg-app-surface group-hover:border-accent-primary/50",
                            )}
                          >
                            {checked && <Check size={11} strokeWidth={3} />}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-medium text-tx-primary">{note.title || t("noteTransfer.untitledNote")}</div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-tx-tertiary">
                              <span className="truncate">{sourceNotebookNames.get(note.notebookId) || t("noteTransfer.uncategorized")}</span>
                              {note.isLocked === 1 && (
                                <span className="ml-auto shrink-0 rounded-full bg-amber-500/12 px-1.5 py-0.5 text-amber-600 dark:text-amber-400">
                                  {t("noteTransfer.locked")}
                                </span>
                              )}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </section>

                {/* 右侧：怎么搬 & 放哪儿 & 状态卡 */}
                <section className="flex flex-col gap-3.5 bg-app-surface/35 p-4 md:min-h-0 md:overflow-y-auto">
                  {/* 操作方式 */}
                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <label className="text-[11px] font-medium text-tx-secondary">{t("noteTransfer.transferMethod")}</label>
                      <span className="text-[10px] text-tx-tertiary">
                        {mode === "move" ? t("noteTransfer.moveHint") : t("noteTransfer.copyHint")}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setMode("copy")}
                        className={cn(
                          "flex h-10 items-center justify-center gap-1.5 rounded-2xl border text-xs font-medium transition-all duration-200 active:scale-[0.97]",
                          mode === "copy"
                            ? "border-accent-primary/60 bg-accent-primary/12 text-accent-primary shadow-sm shadow-accent-primary/10"
                            : "border-app-border/80 bg-app-elevated/80 text-tx-secondary hover:border-app-border hover:text-tx-primary",
                        )}
                      >
                        <Copy size={14} />{t("noteTransfer.copy")}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setMode("move"); setIncludeAttachments(true); }}
                        className={cn(
                          "flex h-10 items-center justify-center gap-1.5 rounded-2xl border text-xs font-medium transition-all duration-200 active:scale-[0.97]",
                          mode === "move"
                            ? "border-amber-500/60 bg-amber-500/12 text-amber-600 shadow-sm shadow-amber-500/10 dark:text-amber-400"
                            : "border-app-border/80 bg-app-elevated/80 text-tx-secondary hover:border-app-border hover:text-tx-primary",
                        )}
                      >
                        <MoveRight size={14} />{t("noteTransfer.safeMove")}
                      </button>
                    </div>
                  </div>

                  {/* 目标位置 */}
                  <div>
                    <label className="mb-1.5 block text-[11px] font-medium text-tx-secondary">
                      {byFolder ? t("noteTransfer.targetFolder") : t("noteTransfer.targetNotebook")}
                    </label>
                    <select
                      value={targetNotebookId}
                      onChange={(event) => setTargetNotebookId(event.target.value)}
                      disabled={loading || executing}
                      className="h-9 w-full rounded-xl border border-app-border/80 bg-app-elevated px-3 text-xs text-tx-primary outline-none transition-colors focus:border-accent-primary"
                    >
                      {byFolder && <option value="">{hasTarget ? t("noteTransfer.spaceRoot") : t("noteTransfer.chooseTargetSpace")}</option>}
                      {!byFolder && targetNotebooks.length === 0 && <option value="">{t("noteTransfer.noTargetNotebooks")}</option>}
                      {targetNotebooks.map((notebook) => (
                        <option key={notebook.id} value={notebook.id}>{notebook.path}</option>
                      ))}
                    </select>
                  </div>

                  {/* 收缩次要选项：默认折叠，按需展开 */}
                  <div className="overflow-hidden rounded-2xl border border-app-border/75 bg-app-elevated/70 transition-colors">
                    <button
                      type="button"
                      onClick={() => setAdvancedOpen(v => !v)}
                      aria-expanded={advancedOpen}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[11px] transition-colors hover:bg-app-hover/60"
                    >
                      <span className="inline-flex items-center gap-1.5 font-medium text-tx-secondary">
                        <SlidersHorizontal size={12} className="text-tx-tertiary" />
                        {t("noteTransfer.moreOptions")}
                      </span>
                      <span className="inline-flex items-center gap-1.5 text-[10px] text-tx-tertiary">
                        <span>{advancedSummary}</span>
                        <ChevronDown size={13} className={cn("transition-transform duration-200", advancedOpen && "rotate-180")} />
                      </span>
                    </button>
                    {advancedOpen && (
                      <div className="space-y-2 border-t border-app-border/60 px-3 pb-3 pt-2.5 animate-nowen-tree-reveal">
                        <div className="grid grid-cols-2 gap-2">
                          <label className={cn(
                            "flex cursor-pointer items-center gap-2 rounded-xl border border-app-border/70 bg-app-surface/70 px-2.5 py-2 text-[11px] text-tx-secondary transition-colors hover:border-accent-primary/40",
                            mode === "move" && "cursor-not-allowed opacity-60",
                          )}>
                            <input
                              type="checkbox"
                              disabled={mode === "move"}
                              checked={includeAttachments}
                              onChange={(event) => setIncludeAttachments(event.target.checked)}
                            />
                            {t("noteTransfer.copyAttachments")}
                          </label>
                          <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-app-border/70 bg-app-surface/70 px-2.5 py-2 text-[11px] text-tx-secondary transition-colors hover:border-accent-primary/40">
                            <input
                              type="checkbox"
                              checked={includeTags}
                              onChange={(event) => setIncludeTags(event.target.checked)}
                            />
                            {t("noteTransfer.mapTags")}
                          </label>
                        </div>
                        <p className="text-[10px] leading-4 text-tx-tertiary">
                          {t("noteTransfer.linksHint")}
                        </p>
                      </div>
                    )}
                  </div>

                  {/* 动态状态卡：根据当前进度自然切换 */}
                  <div className="mt-auto">
                    {error ? (
                      <div
                        ref={feedback}
                        aria-live="polite"
                        className="flex items-start gap-2 rounded-2xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-600 animate-nowen-tree-reveal dark:text-red-400"
                      >
                        <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                        <span className="leading-5">{error.key ? t(error.key) : translateTransferIssue(t, error.message, error.code)}</span>
                      </div>
                    ) : result ? (
                      <div
                        ref={feedback}
                        aria-live="polite"
                        className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-3.5 animate-nowen-tree-reveal"
                      >
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-white">
                            <Check size={12} strokeWidth={3} />
                          </span>
                          {t("noteTransfer.completed")}
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] font-medium text-tx-secondary">
                          {byFolder && <span className="rounded-full bg-app-elevated/85 px-2 py-0.5">{t("noteTransfer.folderCount", { count: result.copiedNotebookCount })}</span>}
                          <span className="rounded-full bg-app-elevated/85 px-2 py-0.5">{t("noteTransfer.noteCount", { count: result.copiedNoteCount })}</span>
                          {result.copiedAttachmentCount > 0 && (
                            <span className="rounded-full bg-app-elevated/85 px-2 py-0.5">{t("noteTransfer.attachmentCount", { count: result.copiedAttachmentCount })}</span>
                          )}
                        </div>
                        <p className="mt-2 text-[11px] leading-4 text-tx-tertiary">
                          {result.skippedAttachmentCount > 0 && t("noteTransfer.skippedAttachments", { count: result.skippedAttachmentCount }) + " · "}
                          {result.mode === "move" ? t("noteTransfer.moveResult") : t("noteTransfer.copyResult")}
                        </p>
                      </div>
                    ) : preview ? (
                      <div
                        ref={feedback}
                        aria-live="polite"
                        className={cn(
                          "space-y-2.5 rounded-2xl border p-3.5 animate-nowen-tree-reveal",
                          preview.canExecute
                            ? "border-emerald-500/30 bg-emerald-500/[0.07]"
                            : "border-red-500/30 bg-red-500/[0.07]",
                        )}
                      >
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-tx-primary">
                          {preview.canExecute
                            ? <Check size={15} className="text-emerald-500" />
                            : <AlertTriangle size={15} className="text-red-500" />}
                          {preview.canExecute ? t("noteTransfer.previewPassed") : t("noteTransfer.previewBlocked")}
                        </div>
                        <div className="flex flex-wrap gap-1.5 text-[10px] font-medium text-tx-secondary">
                          {byFolder && <span className="rounded-full bg-app-elevated/90 px-2 py-0.5">{t("noteTransfer.folderCount", { count: preview.notebookCount })}</span>}
                          <span className="rounded-full bg-app-elevated/90 px-2 py-0.5">{t("noteTransfer.noteCount", { count: preview.noteCount })}</span>
                          <span className="rounded-full bg-app-elevated/90 px-2 py-0.5">{t("noteTransfer.attachmentCount", { count: preview.attachmentCount })}</span>
                          {preview.attachmentBytes > 0 && (
                            <span className="rounded-full bg-app-elevated/90 px-2 py-0.5">{formatBytes(preview.attachmentBytes)}</span>
                          )}
                          {preview.tagCount > 0 && (
                            <span className="rounded-full bg-app-elevated/90 px-2 py-0.5">{t("noteTransfer.tagCount", { count: preview.tagCount })}</span>
                          )}
                        </div>
                        {Array.from(new Set(preview.blockers.map(item => translateTransferIssue(t, item.message, item.code)))).map(message => (
                          <div key={message} className="text-[11px] leading-4 text-red-500">• {message}</div>
                        ))}
                        {preview.warnings.map((warning, index) => (
                          <div key={index} className="text-[11px] leading-4 text-amber-600 dark:text-amber-400">• {translateTransferIssue(t, warning)}</div>
                        ))}
                      </div>
                    ) : (
                      <div className="rounded-2xl border border-dashed border-app-border/80 bg-app-elevated/50 px-3.5 py-3 text-[11px] leading-5 text-tx-tertiary">
                        {selectedIds.size === 0 ? (
                          <span className="inline-flex items-center gap-1.5">
                            <Sparkles size={13} className="shrink-0 text-accent-primary/80" />
                            {t("noteTransfer.chooseContentHint")}
                          </span>
                        ) : !hasTarget ? (
                          <span>{t("noteTransfer.noTargetHint")}</span>
                        ) : !byFolder && !targetNotebookId ? (
                          <span>{t("noteTransfer.chooseNotebookHint")}</span>
                        ) : (
                          <span className="inline-flex items-center gap-2 text-tx-secondary">
                            <span className="relative flex h-2 w-2 shrink-0">
                              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent-primary opacity-60" />
                              <span className="relative inline-flex h-2 w-2 rounded-full bg-accent-primary" />
                            </span>
                            {t(byFolder ? "noteTransfer.readyFolders" : "noteTransfer.readyNotes", { count: selectedIds.size })}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </section>
              </div>
            </fieldset>

            {/* 底部操作栏：极简 3 步指引 + 灵动按钮 */}
            <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-app-border/70 px-5 py-3">
              <div className="hidden items-center gap-1.5 text-[11px] text-tx-tertiary sm:flex">
                {[
                  { step: 1, label: t("noteTransfer.stepSelect") },
                  { step: 2, label: t("noteTransfer.preview") },
                  { step: 3, label: t("noteTransfer.stepExecute") },
                ].map((item, idx) => {
                  const done = currentStep > item.step || !!result;
                  const active = currentStep === item.step && !result;
                  return (
                    <React.Fragment key={item.step}>
                      {idx > 0 && <span className="h-px w-3 bg-app-border" />}
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full px-2 py-0.5 transition-all duration-200",
                          done
                            ? "text-emerald-600 dark:text-emerald-400"
                            : active
                              ? "bg-accent-primary/10 font-medium text-accent-primary"
                              : "text-tx-tertiary",
                        )}
                      >
                        <span
                          className={cn(
                            "flex h-3.5 w-3.5 items-center justify-center rounded-full text-[9px] font-semibold",
                            done
                              ? "bg-emerald-500 text-white"
                              : active
                                ? "bg-accent-primary text-white"
                                : "bg-app-surface text-tx-tertiary",
                          )}
                        >
                          {done ? <Check size={9} strokeWidth={3} /> : item.step}
                        </span>
                        {item.label}
                      </span>
                    </React.Fragment>
                  );
                })}
              </div>

              <div className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  disabled={executing || previewing}
                  className="h-9 rounded-full px-3.5 text-xs text-tx-secondary transition-colors hover:bg-app-hover hover:text-tx-primary active:scale-95 disabled:opacity-40"
                >
                  {t("noteTransfer.close")}
                </button>
                <button
                  type="button"
                  onClick={() => void handlePreview()}
                  disabled={!canPreview}
                  className={cn(
                    "inline-flex h-9 items-center gap-1.5 rounded-full border px-4 text-xs font-medium transition-all duration-200 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40",
                    canPreview && !preview?.canExecute
                      ? "border-accent-primary/55 bg-accent-primary/10 text-accent-primary shadow-sm hover:bg-accent-primary/15"
                      : "border-app-border bg-app-surface text-tx-secondary hover:bg-app-hover",
                  )}
                >
                  {previewing && <Loader2 size={13} className="animate-spin" />}
                  {t("noteTransfer.preview")}
                </button>
                <button
                  type="button"
                  onClick={() => void handleExecute()}
                  disabled={!preview?.canExecute || busy}
                  className={cn(
                    "group inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-medium text-white shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md active:scale-95 disabled:translate-y-0 disabled:cursor-not-allowed disabled:opacity-35 disabled:shadow-none",
                    mode === "move" ? "bg-amber-600 hover:bg-amber-500" : "bg-accent-primary hover:opacity-95",
                  )}
                >
                  {executing
                    ? <Loader2 size={13} className="animate-spin" />
                    : <ChevronRight size={14} className="transition-transform duration-200 group-hover:translate-x-0.5" />}
                  {mode === "move" ? t("noteTransfer.executeMove") : t("noteTransfer.executeCopy")}
                </button>
              </div>
            </footer>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
