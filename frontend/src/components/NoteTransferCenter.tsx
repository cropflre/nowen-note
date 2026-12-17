import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  ChevronRight,
  Copy,
  FileText,
  Folder,
  Loader2,
  MoveRight,
  Search,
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

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => openDialog()}
          className="fixed right-4 z-40 inline-flex h-10 items-center gap-2 rounded-full border border-app-border bg-app-elevated px-3 text-xs font-medium text-tx-secondary shadow-lg backdrop-blur transition-colors hover:border-accent-primary/40 hover:text-accent-primary max-md:h-11 max-md:w-11 max-md:justify-center max-md:px-0"
          style={{ bottom: "calc(var(--safe-area-bottom, 0px) + 5.25rem)" }}
          title="个人空间与团队空间之间复制或移动笔记"
          aria-label="跨空间转移笔记"
        >
          <ArrowLeftRight size={16} />
          <span className="max-md:hidden">跨空间</span>
        </button>
      )}

      {open && createPortal(
        <div
          className="fixed inset-0 z-[140] flex items-center justify-center bg-black/45 p-3 backdrop-blur-sm"
          data-swipe-blocker=""
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !executing && !previewing) setOpen(false);
          }}
        >
          <div className="flex max-h-[92dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-app-border bg-app-elevated shadow-2xl">
            <header className="flex shrink-0 items-center gap-3 border-b border-app-border px-4 py-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent-primary/10 text-accent-primary">
                <ArrowLeftRight size={18} />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-semibold text-tx-primary">跨空间复制与移动</h2>
                <p className="mt-0.5 text-[11px] text-tx-tertiary">在个人空间与团队空间之间转移，预检后再执行</p>
              </div>
              <button
                type="button"
                disabled={executing || previewing}
                onClick={() => setOpen(false)}
                className="rounded-lg p-2 text-tx-tertiary hover:bg-app-hover disabled:opacity-40"
                aria-label="关闭"
              >
                <X size={18} />
              </button>
            </header>

            <fieldset disabled={busy || !!result} className="contents">
              <div className="grid min-h-0 min-w-0 flex-1 overflow-y-auto md:overflow-hidden md:grid-cols-[minmax(0,1.05fr)_minmax(320px,0.95fr)]">
              <section className="flex h-[48dvh] min-h-[320px] min-w-0 flex-col border-b border-app-border md:h-auto md:min-h-0 md:border-b-0 md:border-r">
                <div className="space-y-2 border-b border-app-border p-3">
                  <label className="block text-[11px] font-medium text-tx-tertiary">源空间</label>
                  <select
                    value={workspaceKey(sourceWorkspaceId)}
                    onChange={(event) => {
                      setSelectedIds(new Set());
                      setQuery("");
                      selectedTarget.current = null;
                      setSourceWorkspaceId(normalizeWorkspaceId(event.target.value));
                    }}
                    disabled={loading || executing}
                    className="h-9 w-full rounded-lg border border-app-border bg-app-surface px-3 text-xs text-tx-primary outline-none focus:border-accent-primary"
                  >
                    {spaces.map((space) => (
                      <option key={space.id} value={space.id}>{space.icon || ""} {space.name}</option>
                    ))}
                  </select>
                  <div className="grid grid-cols-2 gap-1 rounded-lg bg-app-surface p-1">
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
                        className={cn("flex h-8 items-center justify-center gap-2 rounded-md text-xs font-medium",
                          folders === byFolder ? "bg-app-elevated text-accent-primary shadow-sm" : "text-tx-secondary")}
                      >
                        {folders ? <Folder size={14} /> : <FileText size={14} />}
                        {folders ? "按目录" : "按笔记"}
                      </button>
                    ))}
                  </div>
                  <div className="relative">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-tx-tertiary" />
                    <input
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder={byFolder ? "搜索目录名称或路径" : "搜索笔记或笔记本"}
                      className="h-9 w-full rounded-lg border border-app-border bg-app-surface pl-9 pr-3 text-xs text-tx-primary outline-none placeholder:text-tx-tertiary focus:border-accent-primary"
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-tx-tertiary">
                    <span>已选 {selectedIds.size} {byFolder ? "个目录（含全部子目录）" : "篇笔记"}</span>
                    <button
                      type="button"
                      disabled={!visible.length}
                      onClick={() => toggleSelection(visible)}
                      className="text-accent-primary hover:underline"
                    >
                      {allSelected ? "取消全选" : "全选当前结果"}
                    </button>
                  </div>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto p-2">
                  {loading ? (
                    <div className="flex h-full min-h-40 items-center justify-center text-xs text-tx-tertiary">
                      <Loader2 size={16} className="mr-2 animate-spin" />加载中…
                    </div>
                  ) : byFolder ? (
                    filteredFolders.length === 0 ? (
                      <div className="p-6 text-center text-xs text-tx-tertiary">没有匹配的目录</div>
                    ) : filteredFolders.map(folder => {
                      const inherited = folder.ancestorIds.some(id => selectedIds.has(id));
                      const checked = inherited || selectedIds.has(folder.id);
                      return (
                        <label key={folder.id} style={{ marginLeft: Math.min(5, folder.ancestorIds.length) * 14 }} className={cn(
                          "mb-1 flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs",
                          checked ? "border-accent-primary/40 bg-accent-primary/10" : "border-transparent hover:bg-app-hover",
                          !folder.canTransfer ? "opacity-60" : inherited ? "text-tx-secondary" : "cursor-pointer",
                        )}>
                          <input type="checkbox" aria-label={folder.path} checked={checked}
                            disabled={inherited || !folder.canTransfer} onChange={() => toggleSelection([folder.id])} />
                          <Folder size={16} className="shrink-0 text-accent-primary" />
                          <span className="min-w-0 flex-1" title={folder.path}>
                            <span className="block truncate font-medium text-tx-primary">{folder.name}</span>
                            {folder.name !== folder.path && <span className="mt-1 block truncate text-[10px] text-tx-tertiary">{folder.path}</span>}
                          </span>
                          <span className="shrink-0 text-[11px] text-tx-tertiary">
                            {!folder.canTransfer ? "受保护或权限不足" : inherited ? "已含在上级" : folder.noteCount + " 篇"}
                          </span>
                        </label>
                      );
                    })
                  ) : filteredNotes.length === 0 ? (
                    <div className="flex h-full min-h-40 flex-col items-center justify-center text-xs text-tx-tertiary">
                      <FileText size={24} className="mb-2 opacity-40" />没有可选笔记
                    </div>
                  ) : filteredNotes.map((note) => {
                    const checked = selectedIds.has(note.id);
                    return (
                      <label
                        key={note.id}
                        className={cn(
                          "mb-1 flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2.5 transition-colors",
                          checked
                            ? "border-accent-primary/40 bg-accent-primary/10"
                            : "border-transparent hover:bg-app-hover",
                          note.isLocked && mode === "move" && "cursor-not-allowed opacity-55",
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={note.isLocked === 1 && mode === "move"}
                          onChange={() => toggleSelection([note.id])}
                          className="mt-0.5"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium text-tx-primary">{note.title || "无标题笔记"}</div>
                          <div className="mt-1 flex items-center gap-1 text-[10px] text-tx-tertiary">
                            <Folder size={10} />
                            <span className="truncate">{sourceNotebookNames.get(note.notebookId) || "未知笔记本"}</span>
                            {note.isLocked === 1 && <span className="ml-auto text-amber-500">已锁定</span>}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </section>

              <section className="p-4 md:min-h-0 md:overflow-y-auto">
                <div className="space-y-4">
                  <div>
                    <label className="mb-1.5 block text-[11px] font-medium text-tx-tertiary">操作方式</label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setMode("copy")}
                        className={cn(
                          "flex h-11 items-center justify-center gap-2 rounded-lg border text-xs font-medium",
                          mode === "copy" ? "border-accent-primary bg-accent-primary/10 text-accent-primary" : "border-app-border text-tx-secondary hover:bg-app-hover",
                        )}
                      >
                        <Copy size={15} />复制
                      </button>
                      <button
                        type="button"
                        onClick={() => { setMode("move"); setIncludeAttachments(true); }}
                        className={cn(
                          "flex h-11 items-center justify-center gap-2 rounded-lg border text-xs font-medium",
                          mode === "move" ? "border-amber-500 bg-amber-500/10 text-amber-600 dark:text-amber-400" : "border-app-border text-tx-secondary hover:bg-app-hover",
                        )}
                      >
                        <MoveRight size={15} />安全移动
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-[11px] font-medium text-tx-tertiary">目标空间</label>
                    <select
                      value={workspaceKey(targetWorkspaceId)}
                      onChange={(event) => void handleTargetWorkspaceChange(event.target.value)}
                      disabled={loading || executing}
                      className="h-9 w-full rounded-lg border border-app-border bg-app-surface px-3 text-xs text-tx-primary outline-none focus:border-accent-primary"
                    >
                      {!targetOptions.length && <option value="">暂无可选空间，请先创建或加入团队空间</option>}
                      {targetOptions.map((space) => (
                        <option key={space.id} value={space.id}>{space.icon || ""} {space.name}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-[11px] font-medium text-tx-tertiary">{byFolder ? "目标位置" : "目标笔记本"}</label>
                    <select
                      value={targetNotebookId}
                      onChange={(event) => setTargetNotebookId(event.target.value)}
                      disabled={loading || executing}
                      className="h-9 w-full rounded-lg border border-app-border bg-app-surface px-3 text-xs text-tx-primary outline-none focus:border-accent-primary"
                    >
                      {byFolder && <option value="">{hasTarget ? "空间根目录" : "请先选择目标空间"}</option>}
                      {!byFolder && targetNotebooks.length === 0 && <option value="">没有可写入的笔记本</option>}
                      {targetNotebooks.map((notebook) => (
                        <option key={notebook.id} value={notebook.id}>{notebook.path}</option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-app-border px-3 py-2 text-xs text-tx-secondary">
                      <input type="checkbox" disabled={mode === "move"} checked={includeAttachments} onChange={(event) => setIncludeAttachments(event.target.checked)} />
                      复制附件
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-app-border px-3 py-2 text-xs text-tx-secondary">
                      <input type="checkbox" checked={includeTags} onChange={(event) => setIncludeTags(event.target.checked)} />
                      映射标签
                    </label>
                  </div>

                  {mode === "move" && !result && (
                    <div className="flex gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[11px] leading-5 text-amber-700 dark:text-amber-300">
                      <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                      目标副本校验成功后，{byFolder ? "源目录及其中的笔记" : "源笔记"}将移入回收站。
                    </div>
                  )}

                  {error && (
                    <div ref={feedback} aria-live="polite" className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">{error}</div>
                  )}

                  {preview && (
                    <div ref={feedback} aria-live="polite" className="space-y-2 rounded-xl border border-app-border bg-app-surface p-3">
                      <div className="flex items-center gap-2 text-xs font-medium text-tx-primary">
                        {preview.canExecute ? <Check size={15} className="text-emerald-500" /> : <AlertTriangle size={15} className="text-red-500" />}
                        {preview.canExecute ? "预检通过" : "预检未通过"}
                      </div>
                      <div className="grid grid-cols-2 gap-1 text-[11px] text-tx-secondary">
                        {byFolder && <span>目录：{preview.notebookCount}</span>}
                        <span>笔记：{preview.noteCount}</span>
                        <span>标签：{preview.tagCount}</span>
                        <span>附件：{preview.attachmentCount}</span>
                        <span>体积：{formatBytes(preview.attachmentBytes)}</span>
                      </div>
                      {Array.from(new Set(preview.blockers.map(item => item.message))).map(message => (
                        <div key={message} className="text-[11px] leading-5 text-red-500">• {message}</div>
                      ))}
                      {preview.warnings.map((warning, index) => (
                        <div key={index} className="text-[11px] leading-5 text-amber-600 dark:text-amber-400">• {warning}</div>
                      ))}
                    </div>
                  )}

                  {result && (
                    <div ref={feedback} aria-live="polite" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
                      <div className="flex items-center gap-2 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                        <Check size={15} />操作完成
                      </div>
                      <div className="mt-2 text-[11px] leading-5 text-tx-secondary">
                        已创建 {byFolder && `${result.copiedNotebookCount} 个目录、`}{result.copiedNoteCount} 篇笔记，复制 {result.copiedAttachmentCount} 个附件。
                        {result.skippedAttachmentCount > 0 && `已跳过 ${result.skippedAttachmentCount} 个缺失附件。`}
                        {result.mode === "move" ? "源内容已放入回收站。" : "源内容保持不变。"}
                      </div>
                    </div>
                  )}
                </div>
              </section>
              </div>
            </fieldset>

            <footer className="flex shrink-0 flex-wrap items-center justify-end md:justify-between gap-2 border-t border-app-border px-4 py-3">
              <span className="hidden text-[10px] text-tx-tertiary md:block">同批次笔记链接会自动更新，其他链接保留原地址</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  disabled={executing || previewing}
                  className="h-9 rounded-lg px-4 text-xs text-tx-secondary hover:bg-app-hover disabled:opacity-40"
                >
                  关闭
                </button>
                <button
                  type="button"
                  onClick={() => void handlePreview()}
                  disabled={busy || !!result || selectedIds.size === 0 || !hasTarget || (!byFolder && !targetNotebookId)}
                  className="inline-flex h-9 items-center gap-2 rounded-lg border border-app-border px-4 text-xs font-medium text-tx-secondary hover:bg-app-hover disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {previewing && <Loader2 size={14} className="animate-spin" />}
                  预检
                </button>
                <button
                  type="button"
                  onClick={() => void handleExecute()}
                  disabled={!preview?.canExecute || busy}
                  className={cn(
                    "inline-flex h-9 items-center gap-2 rounded-lg px-4 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-40",
                    mode === "move" ? "bg-amber-600 hover:bg-amber-700" : "bg-accent-primary hover:opacity-90",
                  )}
                >
                  {executing ? <Loader2 size={14} className="animate-spin" /> : <ChevronRight size={14} />}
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
