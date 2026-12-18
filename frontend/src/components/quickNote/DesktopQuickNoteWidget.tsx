import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ExternalLink, FilePlus2, Folder, LoaderCircle, Pin, Save, StickyNote, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api, getServerUrl } from "@/lib/api";
import { getAccessToken, isSameAuthSession } from "@/lib/authSession";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import type { DesktopQuickNoteWindowAPI } from "@/lib/desktopBridge";
import type { Note, Notebook } from "@/types";
import { cn } from "@/lib/utils";

const windowButtonClass =
  "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-tx-secondary outline-offset-2 hover:bg-app-hover hover:text-tx-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-primary disabled:opacity-50 [-webkit-app-region:no-drag]";

interface DesktopQuickNoteWidgetProps {
  bridge: DesktopQuickNoteWindowAPI;
  initialPinned: boolean;
  defaultNotebookId: string;
}

interface QuickNoteLocalDraft {
  title: string;
  content: string;
  notebookId: string;
}

function buildAutoTitle(content: string, fallbackPrefix: string): string {
  const firstLine = content
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, "").trim())
    .find(Boolean);
  if (firstLine) return firstLine.slice(0, 60);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${fallbackPrefix} ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export default function DesktopQuickNoteWidget({
  bridge,
  initialPinned,
  defaultNotebookId,
}: DesktopQuickNoteWidgetProps) {
  const { t } = useTranslation();
  const [scope] = useState(() => ({
    account: getOfflineQueueStorageKey(),
    token: getAccessToken(),
    server: getServerUrl(),
  }));
  const draftKey = useMemo(() => `nowen-quick-note-draft:${scope.account}`, [scope.account]);

  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [selectedNotebookId, setSelectedNotebookId] = useState<string>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(draftKey) || "null") as QuickNoteLocalDraft | null;
      return saved?.notebookId || defaultNotebookId || "";
    } catch {
      return defaultNotebookId || "";
    }
  });
  const [title, setTitle] = useState<string>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(draftKey) || "null") as QuickNoteLocalDraft | null;
      return saved?.title || "";
    } catch {
      return "";
    }
  });
  const [content, setContent] = useState<string>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(draftKey) || "null") as QuickNoteLocalDraft | null;
      return saved?.content || "";
    } catch {
      return "";
    }
  });
  const [savedNote, setSavedNote] = useState<Note | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [pinned, setPinned] = useState(initialPinned);
  const [pinning, setPinning] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const savingRef = useRef(false);

  const isSessionCurrent = useCallback(() => {
    const token = getAccessToken();
    return Boolean(scope.token && token && isSameAuthSession(scope.token, token))
      && scope.account === getOfflineQueueStorageKey()
      && scope.server === getServerUrl();
  }, [scope]);

  // 持久暂存本机草稿（账号隔离），防止意外关闭或断网丢字
  useEffect(() => {
    try {
      if (!title.trim() && !content.trim()) {
        localStorage.removeItem(draftKey);
      } else {
        localStorage.setItem(draftKey, JSON.stringify({ title, content, notebookId: selectedNotebookId }));
      }
    } catch {
      // ignore storage errors
    }
  }, [content, draftKey, selectedNotebookId, title]);

  // 加载可写笔记本列表并确定默认目录
  useEffect(() => {
    let active = true;
    void api.getNotebooks().then((list) => {
      if (!active || !isSessionCurrent()) return;
      const writable = (list || []).filter((nb) => {
        if (!nb?.id) return false;
        if (nb.id.startsWith("__nowen_root_documents__")) return false;
        if (nb.myRole === "viewer") return false;
        if (nb.permission && nb.permission !== "write" && nb.permission !== "manage") {
          return false;
        }
        return true;
      });
      setNotebooks(writable);
      setSelectedNotebookId((current) => {
        if (current && writable.some((nb) => nb.id === current)) return current;
        if (defaultNotebookId && writable.some((nb) => nb.id === defaultNotebookId)) return defaultNotebookId;
        return writable[0]?.id || "";
      });
    }).catch(() => {
      if (active) setErrorMessage(t("quickNote.loadNotebooksFailed", { defaultValue: "加载笔记本列表失败" }));
    });
    return () => { active = false; };
  }, [defaultNotebookId, isSessionCurrent, t]);

  // 初次加载与重复呼出时自动聚焦输入框
  useEffect(() => {
    textareaRef.current?.focus();
    const offFocus = bridge.onFocus(() => {
      textareaRef.current?.focus();
    });
    return offFocus;
  }, [bridge]);

  const handleSave = useCallback(async (options?: { openInMain?: boolean; resetAfter?: boolean }) => {
    if (savingRef.current || !isSessionCurrent()) return;
    const trimmedTitle = title.trim();
    const trimmedContent = content.trim();
    if (!trimmedTitle && !trimmedContent) {
      if (options?.openInMain && savedNote) {
        await bridge.openInMain(savedNote.id);
      }
      return;
    }
    if (!selectedNotebookId) {
      setErrorMessage(t("quickNote.noNotebookAvailable", { defaultValue: "没有可用的目标笔记本，请先在主窗口创建笔记本" }));
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setErrorMessage("");
    setStatusMessage("");
    try {
      const finalTitle = trimmedTitle || buildAutoTitle(trimmedContent, t("quickNote.defaultTitlePrefix", { defaultValue: "快速笔记" }));
      let persisted: Note;
      if (savedNote && !options?.resetAfter) {
        persisted = await api.updateNoteConfirmed(savedNote.id, {
          title: finalTitle,
          content,
          contentText: content,
          contentFormat: "markdown",
          version: savedNote.version,
        });
      } else {
        persisted = await api.createNoteConfirmed({
          notebookId: selectedNotebookId,
          title: finalTitle,
          content,
          contentText: content,
          contentFormat: "markdown",
        });
      }
      try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
      await bridge.notifySaved(persisted.id);

      if (options?.openInMain) {
        await bridge.openInMain(persisted.id);
        return;
      }
      if (options?.resetAfter) {
        setSavedNote(null);
        setTitle("");
        setContent("");
        setStatusMessage(t("quickNote.savedAndReady", { defaultValue: "已保存，可继续记录下一条" }));
        textareaRef.current?.focus();
      } else {
        setSavedNote(persisted);
        if (!trimmedTitle) setTitle(persisted.title);
        setStatusMessage(t("quickNote.saved", { defaultValue: "已保存到笔记本" }));
      }
    } catch (error) {
      setErrorMessage((error as { message?: string } | null)?.message || t("quickNote.saveFailed", { defaultValue: "保存失败，草稿已保留在本机" }));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [bridge, content, draftKey, isSessionCurrent, savedNote, selectedNotebookId, t, title]);

  const handleTogglePin = async () => {
    if (pinning) return;
    setPinning(true);
    try {
      const res = await bridge.setAlwaysOnTop(!pinned);
      if (res.ok) setPinned(res.alwaysOnTop);
    } finally {
      setPinning(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && (event.key === "Enter" || event.key.toLowerCase() === "s")) {
        event.preventDefault();
        void handleSave();
      } else if (event.key === "Escape") {
        event.preventDefault();
        void bridge.close();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [bridge, handleSave]);

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-app-bg text-tx-primary select-none">
      {/* 顶栏（可拖拽） */}
      <header className="flex items-center justify-between gap-2 border-b border-app-border bg-app-surface/90 px-3 py-2 [-webkit-app-region:drag]">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent-primary/12 text-accent-primary">
            <StickyNote size={14} />
          </span>
          <span className="truncate text-xs font-semibold text-tx-primary">
            {t("quickNote.windowTitle", { defaultValue: "快速笔记" })}
          </span>
        </div>

        <div className="flex items-center gap-1 [-webkit-app-region:no-drag]">
          <button
            type="button"
            onClick={() => void handleTogglePin()}
            disabled={pinning}
            className={cn(windowButtonClass, pinned && "bg-accent-primary/12 text-accent-primary")}
            title={pinned ? t("quickNote.unpin", { defaultValue: "取消置顶" }) : t("quickNote.pin", { defaultValue: "窗口置顶" })}
            aria-label={pinned ? t("quickNote.unpin", { defaultValue: "取消置顶" }) : t("quickNote.pin", { defaultValue: "窗口置顶" })}
          >
            <Pin size={14} className={pinned ? "fill-current" : ""} />
          </button>
          <button
            type="button"
            onClick={() => void handleSave({ openInMain: true })}
            disabled={saving || (!title.trim() && !content.trim() && !savedNote)}
            className={windowButtonClass}
            title={t("quickNote.openInMain", { defaultValue: "保存并在主窗口打开" })}
            aria-label={t("quickNote.openInMain", { defaultValue: "保存并在主窗口打开" })}
          >
            <ExternalLink size={14} />
          </button>
          <button
            type="button"
            onClick={() => void bridge.close()}
            className={windowButtonClass}
            title={t("common.close", { defaultValue: "关闭" })}
            aria-label={t("common.close", { defaultValue: "关闭" })}
          >
            <X size={15} />
          </button>
        </div>
      </header>

      {/* 目标位置栏 */}
      <div className="flex items-center gap-2 border-b border-app-border/70 bg-app-surface/40 px-3 py-1.5 text-xs">
        <Folder size={13} className="shrink-0 text-amber-500" />
        <label className="sr-only" htmlFor="quick-note-notebook">
          {t("quickNote.targetNotebook", { defaultValue: "保存位置" })}
        </label>
        <select
          id="quick-note-notebook"
          value={selectedNotebookId}
          disabled={Boolean(savedNote)}
          onChange={(event) => setSelectedNotebookId(event.target.value)}
          className="h-7 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1 text-xs text-tx-secondary outline-none hover:bg-app-hover focus:border-accent-primary/40 focus:bg-app-surface disabled:opacity-70"
        >
          {notebooks.length === 0 ? (
            <option value="">{t("quickNote.loadingNotebooks", { defaultValue: "加载笔记本…" })}</option>
          ) : (
            notebooks.map((nb) => (
              <option key={nb.id} value={nb.id}>
                {nb.icon ? `${nb.icon} ` : ""}{nb.name}
              </option>
            ))
          )}
        </select>
      </div>

      {/* 标题与正文编辑区 */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-3 select-text">
        <input
          type="text"
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
            if (statusMessage) setStatusMessage("");
          }}
          placeholder={t("quickNote.titlePlaceholder", { defaultValue: "标题（可选，留空自动提取首行）" })}
          className="w-full bg-transparent text-sm font-semibold text-tx-primary placeholder:text-tx-tertiary outline-none"
        />
        <textarea
          ref={textareaRef}
          value={content}
          onChange={(event) => {
            setContent(event.target.value);
            if (statusMessage) setStatusMessage("");
          }}
          placeholder={t("quickNote.contentPlaceholder", { defaultValue: "记下想法、灵感或待查片段…支持 Markdown（Ctrl/Cmd + Enter 保存）" })}
          className="min-h-0 flex-1 w-full resize-none bg-transparent text-sm leading-relaxed text-tx-primary placeholder:text-tx-tertiary outline-none"
        />
      </div>

      {/* 底部状态与操作栏 */}
      <footer className="flex items-center justify-between gap-2 border-t border-app-border bg-app-surface/70 px-3 py-2 text-xs">
        <div className="min-w-0 flex-1 truncate">
          {errorMessage ? (
            <span className="text-rose-500">{errorMessage}</span>
          ) : statusMessage ? (
            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
              <Check size={13} />
              {statusMessage}
            </span>
          ) : (
            <span className="text-[11px] text-tx-tertiary">
              {t("quickNote.shortcutHint", { defaultValue: "Ctrl/Cmd + Enter 保存 · Esc 关闭" })}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={saving || (!title.trim() && !content.trim())}
            onClick={() => void handleSave({ resetAfter: true })}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-app-border bg-app-bg px-2.5 text-xs text-tx-secondary transition hover:bg-app-hover hover:text-tx-primary disabled:opacity-50"
            title={t("quickNote.saveAndNew", { defaultValue: "保存并继续记下一条" })}
          >
            <FilePlus2 size={13} />
            <span>{t("quickNote.saveAndNewShort", { defaultValue: "保存并新建" })}</span>
          </button>
          <button
            type="button"
            disabled={saving || (!title.trim() && !content.trim())}
            onClick={() => void handleSave()}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent-primary px-3 text-xs font-medium text-white shadow-xs transition hover:brightness-105 disabled:opacity-50"
          >
            {saving ? <LoaderCircle size={13} className="animate-spin" /> : <Save size={13} />}
            <span>{saving ? t("common.saving", { defaultValue: "保存中…" }) : t("common.save", { defaultValue: "保存" })}</span>
          </button>
        </div>
      </footer>
    </div>
  );
}
