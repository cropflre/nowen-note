import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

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
  const [error, setError] = useState("");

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
      toast.warning("请切换到已登录的账号空间后再进行转移");
      return;
    }
    if (!localStorage.getItem("nowen-token")) {
      toast.warning("请先登录再进行跨空间转移");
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
  }, []);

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
    setError("");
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
      if (requestId.current === current) setError(err?.message || "无法加载转移数据");
    }).finally(() => {
      if (requestId.current === current) setLoading(false);
    });
    return () => { requestId.current++; };
  }, [open, sourceWorkspaceId, byFolder, loadTarget]);

  useEffect(() => {
    setPreview(null);
    setResult(null);
    setError("");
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
      if (requestId.current === current) setError(err?.message || "加载目标目录失败");
    } finally {
      if (requestId.current === current) setLoading(false);
    }
  };

  const handlePreview = async () => {
    const current = requestId.current;
    setPreview(null);
    setPreviewing(true);
    setError("");
    setResult(null);
    try {
      const next = await noteTransferApi.preview(payload);
      if (requestId.current !== current) return;
      if (byFolder && !next.folderRevision) throw new Error("请升级服务端后再转移目录");
      setPreview(next);
      if (next.canExecute) toast.success("预检通过，可以执行转移");
      else toast.warning("预检发现阻断项，请处理后重试");
    } catch (err: any) {
      if (requestId.current === current) setError(err?.message || "预检失败");
    } finally {
      setPreviewing(false);
    }
  };

  const handleExecute = async () => {
    if (!preview?.canExecute) return;
    if (mode === "move") {
      const confirmed = window.confirm(
        `移动到「${targetOptions.find(space => space.id === workspaceKey(targetWorkspaceId))?.name}」并校验成功后，将把源空间中的 ${byFolder ? preview.notebookCount + " 个目录和 " : ""}${preview.noteCount} 篇笔记放入回收站。是否继续？`,
      );
      if (!confirmed) return;
    }
    const current = requestId.current;
    setExecuting(true);
    setError("");
    try {
      const completed = await noteTransferApi.execute({
        ...payload,
        expectedVersions: preview.sourceVersions,
        expectedFolderRevision: preview.folderRevision,
      });
      if (requestId.current !== current) return;
      setPreview(null);
      setResult(completed);
      toast.success("跨空间转移完成");
      window.dispatchEvent(new CustomEvent("nowen:note-transfer-complete", { detail: completed }));
    } catch (err: any) {
      if (requestId.current !== current) return;
      setError(err?.message || "执行转移失败");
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
    ? "含附件 · 含标签"
    : includeAttachments
      ? "仅含附件"
      : includeTags
        ? "仅含标签"
        : "仅正文";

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
          title="个人空间与团队空间之间复制或移动笔记"
          aria-label="跨空间转移笔记"
        >
          <ArrowLeftRight size={15} className="transition-transform duration-300 group-hover:rotate-180" />
          <span className="max-md:hidden">跨空间</span>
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
          <div className="flex max-h-[90dvh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-app-border/90 bg-app-elevated shadow-2xl animate-nowen-rise-in">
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
                  <h2 className="text-[15px] font-semibold tracking-tight text-tx-primary">空间搬家</h2>
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors duration-200",
                      mode === "move"
                        ? "bg-amber-500/12 text-amber-600 dark:text-amber-400"
                        : "bg-accent-primary/10 text-accent-primary",
                    )}
                  >
                    {mode === "move" ? "搬家模式" : "备份复制"}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-tx-tertiary">挑好内容，选好去处，核对一下就能出发</p>
              </div>
              <button
                type="button"
                disabled={executing || previewing}
                onClick={() => setOpen(false)}
                className="group rounded-full p-2 text-tx-tertiary transition-all duration-200 hover:bg-app-hover hover:text-tx-primary active:scale-90 disabled:opacity-40"
                aria-label="关闭"
              >
                <X size={17} className="transition-transform duration-200 group-hover:rotate-90" />
              </button>
            </header>

            <fieldset disabled={busy || !!result} className="contents">
              {/* 顶部“从哪 → 去哪”直觉传送带 */}
              <div className="shrink-0 px-5 pb-3">
                <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 rounded-2xl border border-app-border/80 bg-app-surface/75 p-2 shadow-inner">
                  <div className="flex min-w-0 items-center gap-2 rounded-xl bg-app-elevated/90 px-2.5 py-1.5 shadow-sm ring-1 ring-app-border/50 transition-all focus-within:ring-accent-primary/50">
                    <span className="shrink-0 rounded-md bg-app-surface px-1.5 py-0.5 text-[10px] font-medium text-tx-tertiary">从</span>
                    <select
                      aria-label="源空间"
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
                        <option key={space.id} value={space.id}>{space.icon || ""} {space.name}</option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={handleSwapSpaces}
                    disabled={!canSwap}
                    title={canSwap ? "一键互换源空间与目标空间" : "搬运方向"}
                    aria-label="互换源空间与目标空间"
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
                    <span className="shrink-0 rounded-md bg-app-surface px-1.5 py-0.5 text-[10px] font-medium text-tx-tertiary">到</span>
                    <select
                      aria-label="目标空间"
                      value={workspaceKey(targetWorkspaceId)}
                      onChange={(event) => void handleTargetWorkspaceChange(event.target.value)}
                      disabled={loading || executing}
                      className="h-6 min-w-0 flex-1 bg-transparent text-xs font-medium text-tx-primary outline-none"
                    >
                      {!targetOptions.length && <option value="">暂无团队空间</option>}
                      {targetOptions.map((space) => (
                        <option key={space.id} value={space.id}>{space.icon || ""} {space.name}</option>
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
                            {folders ? "按目录" : "按笔记"}
                          </button>
                        ))}
                      </div>

                      <div className="relative min-w-0 flex-1">
                        <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-tx-tertiary" />
                        <input
                          value={query}
                          onChange={(event) => setQuery(event.target.value)}
                          placeholder={byFolder ? "搜目录…" : "搜笔记…"}
                          className="h-8 w-full rounded-full border border-app-border/80 bg-app-surface pl-8 pr-7 text-xs text-tx-primary outline-none transition-all placeholder:text-tx-tertiary focus:border-accent-primary/60 focus:bg-app-elevated"
                        />
                        {query && (
                          <button
                            type="button"
                            onClick={() => setQuery("")}
                            aria-label="清空搜索"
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
                            已选 {selectedIds.size} {byFolder ? "个目录" : "篇"}
                          </span>
                        ) : (
                          <span>点选要搬的内容</span>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={!visible.length}
                        onClick={() => toggleSelection(visible)}
                        className="rounded-full px-2 py-0.5 text-[11px] font-medium text-accent-primary transition-colors hover:bg-accent-primary/10 disabled:opacity-35"
                      >
                        {allSelected ? "取消全选" : "全选"}
                      </button>
                    </div>
                  </div>

                  <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
                    {loading ? (
                      <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 text-xs text-tx-tertiary">
                        <Loader2 size={18} className="animate-spin text-accent-primary" />
                        <span>正在整理清单…</span>
                      </div>
                    ) : byFolder ? (
                      filteredFolders.length === 0 ? (
                        <div className="flex h-full min-h-40 flex-col items-center justify-center gap-1.5 text-xs text-tx-tertiary">
                          <Folder size={22} className="opacity-35" />
                          <span>没找到匹配的目录</span>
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
                              {!folder.canTransfer ? "受限" : inherited ? "随上级" : `${folder.noteCount} 篇`}
                            </span>
                          </label>
                        );
                      })
                    ) : filteredNotes.length === 0 ? (
                      <div className="flex h-full min-h-40 flex-col items-center justify-center gap-1.5 text-xs text-tx-tertiary">
                        <FileText size={22} className="opacity-35" />
                        <span>这里还没有可选笔记</span>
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
                            <div className="truncate text-xs font-medium text-tx-primary">{note.title || "无标题笔记"}</div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-tx-tertiary">
                              <span className="truncate">{sourceNotebookNames.get(note.notebookId) || "未分类"}</span>
                              {note.isLocked === 1 && (
                                <span className="ml-auto shrink-0 rounded-full bg-amber-500/12 px-1.5 py-0.5 text-amber-600 dark:text-amber-400">
                                  已锁定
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
                      <label className="text-[11px] font-medium text-tx-secondary">怎么搬</label>
                      <span className="text-[10px] text-tx-tertiary">
                        {mode === "move" ? "核对无误后原件进回收站" : "原空间保留一份"}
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
                        <Copy size={14} />复制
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
                        <MoveRight size={14} />安全移动
                      </button>
                    </div>
                  </div>

                  {/* 目标位置 */}
                  <div>
                    <label className="mb-1.5 block text-[11px] font-medium text-tx-secondary">
                      {byFolder ? "放到哪" : "放进哪个笔记本"}
                    </label>
                    <select
                      value={targetNotebookId}
                      onChange={(event) => setTargetNotebookId(event.target.value)}
                      disabled={loading || executing}
                      className="h-9 w-full rounded-xl border border-app-border/80 bg-app-elevated px-3 text-xs text-tx-primary outline-none transition-colors focus:border-accent-primary"
                    >
                      {byFolder && <option value="">{hasTarget ? "空间根目录" : "先选目标空间"}</option>}
                      {!byFolder && targetNotebooks.length === 0 && <option value="">暂无可用笔记本</option>}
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
                        更多选项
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
                            复制附件
                          </label>
                          <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-app-border/70 bg-app-surface/70 px-2.5 py-2 text-[11px] text-tx-secondary transition-colors hover:border-accent-primary/40">
                            <input
                              type="checkbox"
                              checked={includeTags}
                              onChange={(event) => setIncludeTags(event.target.checked)}
                            />
                            映射标签
                          </label>
                        </div>
                        <p className="text-[10px] leading-4 text-tx-tertiary">
                          同批次笔记间的双链会自动指向新地址，其他链接保持不变。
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
                        <span className="leading-5">{error}</span>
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
                          操作完成
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] font-medium text-tx-secondary">
                          {byFolder && <span className="rounded-full bg-app-elevated/85 px-2 py-0.5">{result.copiedNotebookCount} 目录</span>}
                          <span className="rounded-full bg-app-elevated/85 px-2 py-0.5">{result.copiedNoteCount} 笔记</span>
                          {result.copiedAttachmentCount > 0 && (
                            <span className="rounded-full bg-app-elevated/85 px-2 py-0.5">{result.copiedAttachmentCount} 附件</span>
                          )}
                        </div>
                        <p className="mt-2 text-[11px] leading-4 text-tx-tertiary">
                          {result.skippedAttachmentCount > 0 && `跳过 ${result.skippedAttachmentCount} 个缺失附件 · `}
                          {result.mode === "move" ? "原内容已放进回收站，随时可找回。" : "原空间内容安然无恙。"}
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
                          {preview.canExecute ? "体检通过，随时出发" : "有点小状况，先处理一下"}
                        </div>
                        <div className="flex flex-wrap gap-1.5 text-[10px] font-medium text-tx-secondary">
                          {byFolder && <span className="rounded-full bg-app-elevated/90 px-2 py-0.5">{preview.notebookCount} 目录</span>}
                          <span className="rounded-full bg-app-elevated/90 px-2 py-0.5">{preview.noteCount} 笔记</span>
                          <span className="rounded-full bg-app-elevated/90 px-2 py-0.5">{preview.attachmentCount} 附件</span>
                          {preview.attachmentBytes > 0 && (
                            <span className="rounded-full bg-app-elevated/90 px-2 py-0.5">{formatBytes(preview.attachmentBytes)}</span>
                          )}
                          {preview.tagCount > 0 && (
                            <span className="rounded-full bg-app-elevated/90 px-2 py-0.5">{preview.tagCount} 标签</span>
                          )}
                        </div>
                        {Array.from(new Set(preview.blockers.map(item => item.message))).map(message => (
                          <div key={message} className="text-[11px] leading-4 text-red-500">• {message}</div>
                        ))}
                        {preview.warnings.map((warning, index) => (
                          <div key={index} className="text-[11px] leading-4 text-amber-600 dark:text-amber-400">• {warning}</div>
                        ))}
                      </div>
                    ) : (
                      <div className="rounded-2xl border border-dashed border-app-border/80 bg-app-elevated/50 px-3.5 py-3 text-[11px] leading-5 text-tx-tertiary">
                        {selectedIds.size === 0 ? (
                          <span className="inline-flex items-center gap-1.5">
                            <Sparkles size={13} className="shrink-0 text-accent-primary/80" />
                            先在左边勾几项想搬的内容吧
                          </span>
                        ) : !hasTarget ? (
                          <span>还没有目标空间，先创建或加入一个团队空间</span>
                        ) : !byFolder && !targetNotebookId ? (
                          <span>挑一个目标笔记本就能开始预检</span>
                        ) : (
                          <span className="inline-flex items-center gap-2 text-tx-secondary">
                            <span className="relative flex h-2 w-2 shrink-0">
                              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent-primary opacity-60" />
                              <span className="relative inline-flex h-2 w-2 rounded-full bg-accent-primary" />
                            </span>
                            已挑好 {selectedIds.size} {byFolder ? "个目录" : "篇笔记"}，点「预检」核对一下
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
                  { step: 1, label: "挑内容" },
                  { step: 2, label: "预检" },
                  { step: 3, label: "出发" },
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
                  关闭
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
                  预检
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
                  {mode === "move" ? "执行安全移动" : "执行复制"}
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
