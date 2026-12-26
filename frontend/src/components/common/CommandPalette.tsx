import { useTranslation } from "react-i18next";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import {
  BrainCircuit,
  Clock,
  Columns2,
  FileText,
  Table2,
  Loader2,
  Maximize2,
  Minimize2,
  Search as SearchIcon,
  Puzzle,
  X,
} from "lucide-react";
import { useApp, useAppActions } from "@/store/AppContext";
import { useNoteLoader } from "@/hooks/useNoteLoader";
import { useUserPreferences } from "@/hooks/useUserPreferences";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import { pushMindMapAppPath } from "@/lib/mindMapDeepLink";
import { getCurrentSheetAppRoute, pushSheetAppPath } from "@/lib/sheetDeepLink";
import { getCurrentExcelAppRoute, pushExcelAppPath } from "@/lib/excelDeepLink";
import { highlightTextNode, sanitizeSearchHtml } from "@/lib/searchHighlight";
import { requestSearchLocate } from "@/lib/searchLocate";
import {
  detectShortcutPlatform,
  detectShortcutSurface,
  formatShortcutForCommand,
  isShortcutAllowedInTarget,
  shortcutMatchesEvent,
} from "@/lib/shortcutRegistry";
import type { Note, NoteListItem, SearchResult } from "@/types";
import { formatAppDate, parseServerTime } from "@/lib/dateTime";
import { sortNotesByRecentUpdatedAt } from "@/lib/noteListGrouping";
import MobileDrawerUxBridge from "@/components/MobileDrawerUxBridge";
import { pluginApi } from "@/lib/pluginApi";
import { runPluginCallback, usePluginSlots } from "@/lib/unrestrictedPluginHost";
import { dialogMotion, overlayMotion, staggerDelay } from "@/lib/motion";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
}

interface WorkspaceCommand {
  id: string;
  label: string;
  description: string;
  keywords: string[];
  shortcut?: string;
  icon: React.ReactNode;
  run: () => void;
}

/**
 * Cmd-K global note search and workspace commands.
 *
 * The unified content tree is now the only everyday navigation hierarchy, so
 * the former manage/focus command for restoring a middle note-list column is
 * intentionally absent.
 */
export default function CommandPalette({ open, onClose }: CommandPaletteProps) {
  const { t } = useTranslation();
  const { state } = useApp("activeNote", "editorFullscreen", "editorSplit", "notebooks");
  const actions = useAppActions();
  const { loadNote, cancelNoteLoad } = useNoteLoader();
  const { prefs } = useUserPreferences();
  const shortcutPlatform = detectShortcutPlatform();
  const shortcutSurface = detectShortcutSurface();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [recentNotes, setRecentNotes] = useState<NoteListItem[]>([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [pluginContributions, setPluginContributions] = useState<Array<{ pluginId: string; commands?: Array<{ id: string; title: string; action: string; category?: string }>; menus?: Array<{ location: string; command: string }> }>>([]);

  const { commands: v4Commands } = usePluginSlots();

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const workspaceCommands = useMemo<WorkspaceCommand[]>(() => {
    const commands: WorkspaceCommand[] = [];

    const tableRouteActive = getCurrentExcelAppRoute().matched || getCurrentSheetAppRoute().matched;
    if (state.activeNote || tableRouteActive) {
      commands.push({
        id: "toggle-editor-fullscreen",
        label: state.editorFullscreen ? t("remainingAiUi.exitEditorFullscreen") : t("remainingAiUi.enterEditorFullscreen"),
        description: state.editorFullscreen
          ? t("remainingAiUi.restoreNav")
          : t("remainingAiUi.focusDocument"),
        keywords: ["全屏", "专注", "编辑器", "表格", "fullscreen"],
        icon: state.editorFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />,
        run: actions.toggleEditorFullscreen,
      });
    }

    if (state.activeNote) {
      commands.push(
        {
          id: "split-right",
          label: t("remainingAiUi.splitRight"),
          description: t("remainingAiUi.splitRightDesc"),
          keywords: ["分屏", "右侧", "左右", "split"],
          icon: <Columns2 size={16} />,
          run: () => actions.splitEditor({ noteId: state.activeNote!.id, direction: "right" }),
        },
        {
          id: "split-down",
          label: t("remainingAiUi.splitDown"),
          description: t("remainingAiUi.splitDownDesc"),
          keywords: ["分屏", "下方", "上下", "split"],
          icon: <Columns2 size={16} className="rotate-90" />,
          run: () => actions.splitEditor({ noteId: state.activeNote!.id, direction: "down" }),
        },
      );
    }

    if (state.editorSplit) {
      commands.push({
        id: "close-split",
        label: t("remainingAiUi.closeSplit"),
        description: t("remainingAiUi.closeSplitDesc"),
        keywords: ["分屏", "关闭", "split"],
        icon: <X size={16} />,
        run: actions.closeEditorSplit,
      });
    }

    const declared = pluginContributions.flatMap((contribution) => {
      const paletteIds = new Set((contribution.menus || []).filter((menu) => menu.location === "commandPalette").map((menu) => menu.command));
      return (contribution.commands || []).filter((command) => paletteIds.has(command.id)).map((command): WorkspaceCommand => ({
        id: command.id, label: command.title, description: command.category ? t("remainingAiUi.pluginSource", { name: command.category }) : t("remainingAiUi.pluginSource", { name: contribution.pluginId }),
        keywords: ["插件", contribution.pluginId, command.category || ""], icon: <Puzzle size={16} />,
        run: () => { void pluginApi.execute(contribution.pluginId, command.action, state.activeNote ? { noteId: state.activeNote.id } : {}).catch((error) => window.alert(error instanceof Error ? error.message : String(error))); },
      }));
    });
    // API V4 plugins register commands directly; their shortcut is shown as the plugin wrote it.
    const registered = v4Commands.map((command): WorkspaceCommand => ({
      id: `plugin-v4:${command.key}`, label: command.title, description: t("remainingAiUi.pluginSource", { name: command.pluginId }),
      keywords: ["插件", command.pluginId], icon: <Puzzle size={16} />, ...(command.shortcut ? { shortcut: command.shortcut } : {}),
      run: () => runPluginCallback(command.pluginId, "命令", command.run),
    }));
    return [...commands, ...declared, ...registered].map((command) => {
      const shortcut = formatShortcutForCommand(command.id, shortcutPlatform, shortcutSurface);
      return shortcut ? { ...command, shortcut } : command;
    });
  }, [
    t,
    actions,
    state.activeNote,
    state.editorFullscreen,
    state.editorSplit,
    pluginContributions,
    v4Commands,
    shortcutPlatform,
    shortcutSurface,
  ]);

  const normalizedQuery = query.trim();
  const commandQuery = normalizedQuery.startsWith(">")
    ? normalizedQuery.slice(1).trim().toLowerCase()
    : normalizedQuery.toLowerCase();
  const commandOnly = normalizedQuery.startsWith(">");

  const visibleCommands = useMemo(() => {
    if (!commandQuery) return workspaceCommands;
    return workspaceCommands.filter((command) => {
      const haystack = [command.label, command.description, ...command.keywords].join(" ").toLowerCase();
      return haystack.includes(commandQuery);
    });
  }, [commandQuery, workspaceCommands]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setQuery("");
    setResults([]);
    setActiveIdx(0);
    setRecentLoading(true);
    requestAnimationFrame(() => inputRef.current?.focus());
    void pluginApi.contributions().then((rows) => setPluginContributions(rows as typeof pluginContributions)).catch(() => setPluginContributions([]));
    void api.getNotes({ sortBy: "recent", limit: "10" })
      .then((rows) => {
        if (cancelled) return;
        setRecentNotes(sortNotesByRecentUpdatedAt(rows || []).slice(0, 8));
      })
      .catch(() => {
        if (!cancelled) setRecentNotes([]);
      })
      .finally(() => {
        if (!cancelled) setRecentLoading(false);
      });
    return () => { cancelled = true; };
  }, [open]);

  useEffect(() => {
    if (open) return;
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    abortRef.current?.abort();

    if (!normalizedQuery || commandOnly) {
      setResults([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    debounceRef.current = setTimeout(async () => {
      debounceRef.current = null;
      const request = new AbortController();
      abortRef.current = request;
      try {
        const rows = await api.search(normalizedQuery);
        if (request.signal.aborted) return;
        setResults(rows);
        setActiveIdx(0);
      } catch (error) {
        if (request.signal.aborted) return;
        console.warn("[CommandPalette] search failed:", error);
        setResults([]);
      } finally {
        if (!request.signal.aborted) setLoading(false);
      }
    }, 200);
  }, [commandOnly, normalizedQuery, open]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        shortcutMatchesEvent("command-palette", event, shortcutPlatform, shortcutSurface)
        && isShortcutAllowedInTarget("command-palette", event.target)
      ) {
        event.preventDefault();
        if (!open) window.dispatchEvent(new CustomEvent("nowen:open-command-palette"));
      } else if (open && event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, open, shortcutPlatform, shortcutSurface]);

  const openNote = useCallback(async (item: Pick<NoteListItem, "id" | "title" | "notebookId" | "contentFormat">, locateQuery = "") => {
    const show = (note: Note) => {
      if (locateQuery) requestSearchLocate(note.id, locateQuery);
      actions.setActiveNote(note);
      actions.setSelectedNotebook(note.notebookId || null);
      actions.setViewMode("all");
      actions.setMobileView("editor");
      actions.setMobileSidebar(false);
      if (prefs.enableNoteTabs) {
        actions.openNoteTab({
          id: note.id,
          title: note.title,
          notebookId: note.notebookId,
          workspaceId: note.workspaceId,
          contentFormat: note.contentFormat,
          isLocked: note.isLocked,
          isTrashed: note.isTrashed,
          updatedAt: note.updatedAt,
        });
      }
    };
    if (state.activeNote?.id === item.id) {
      cancelNoteLoad();
      show(state.activeNote);
      return;
    }
    await loadNote({
      noteId: item.id,
      summary: { title: item.title || t("remainingAiUi.untitled"), notebookId: item.notebookId, contentFormat: item.contentFormat },
      request: () => api.getNote(item.id),
      onSuccess: show,
      onError: (error) => toast.error((error instanceof Error && error.message) || t("knowledgeTreeUi.openFailed")),
    });
  }, [actions, cancelNoteLoad, loadNote, prefs.enableNoteTabs, state.activeNote, t]);

  const jumpTo = useCallback(async (result: SearchResult) => {
    const locateQuery = commandOnly ? "" : normalizedQuery;
    try {
      if (locateQuery) {
        requestSearchLocate(result.id, locateQuery);
      }
      if (result.resourceType === "sheet") {
        actions.setSearchQuery("");
        actions.setMobileSidebar(false);
        pushSheetAppPath(result.id);
        return;
      }
      if (result.resourceType === "excel") {
        actions.setSearchQuery("");
        actions.setMobileSidebar(false);
        pushExcelAppPath(result.id);
        return;
      }
      if (result.resourceType === "mindmap") {
        actions.setSearchQuery("");
        actions.setMobileSidebar(false);
        pushMindMapAppPath(result.id);
        return;
      }
      await openNote(result, locateQuery);
    } finally {
      onClose();
    }
  }, [actions, commandOnly, normalizedQuery, onClose, openNote]);

  const notebookNameById = useMemo(
    () => new Map(state.notebooks.map((nb) => [nb.id, nb.name])),
    [state.notebooks],
  );

  const openRecentNote = useCallback(async (item: NoteListItem) => {
    try {
      if (item.noteType === "sheet") {
        actions.setMobileSidebar(false);
        pushSheetAppPath(item.id);
        return;
      }
      if (item.noteType === "excel") {
        actions.setMobileSidebar(false);
        pushExcelAppPath(item.id);
        return;
      }
      await openNote(item);
    } finally {
      onClose();
    }
  }, [actions, onClose, openNote]);

  const runCommand = useCallback((command: WorkspaceCommand) => {
    command.run();
    onClose();
  }, [onClose]);

  const onInputKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && commandOnly && visibleCommands[0]) {
      event.preventDefault();
      runCommand(visibleCommands[0]);
      return;
    }
    const showingRecent = !normalizedQuery && !commandOnly && recentNotes.length > 0;
    const activeListLength = showingRecent ? recentNotes.length : results.length;
    if (!activeListLength) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIdx((index) => Math.min(index + 1, activeListLength - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIdx((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (showingRecent) {
        const recent = recentNotes[activeIdx];
        if (recent) void openRecentNote(recent);
      } else if (!loading) { // 搜索词刚改过时，列表里还是上一次的结果
        const result = results[activeIdx];
        if (result) void jumpTo(result);
      }
    }
  }, [activeIdx, commandOnly, jumpTo, loading, normalizedQuery, openRecentNote, recentNotes, results, runCommand, visibleCommands]);

  useEffect(() => {
    const element = listRef.current?.querySelector<HTMLElement>(`[data-idx="${activeIdx}"]`);
    element?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, results]);

  const paletteBody = useMemo(() => {
    if (!open) return null;
    const showEmptySearch = normalizedQuery && !commandOnly && results.length === 0 && !loading;
    return (
      <div
        className="fixed inset-0 z-[200] flex items-start justify-center px-4 pt-[15vh]"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <MobileBackClose onBack={onClose} />
        {/* 面板由懒加载壳在关闭时直接卸载（见 LazyCommandPaletteRuntime），因此只有进入动画：
            关闭保持即时，不拖慢“呼出 → 执行 → 消失”的节奏。 */}
        <motion.div
          className="fixed inset-0 bg-black/45 backdrop-blur-sm"
          aria-hidden
          initial={overlayMotion.initial}
          animate={overlayMotion.animate}
        />
        <motion.div
          className="relative w-full max-w-[660px] overflow-hidden rounded-[26px] border border-app-border/80 bg-app-elevated/95 shadow-2xl backdrop-blur-2xl"
          initial={dialogMotion.initial}
          animate={dialogMotion.animate}
          role="dialog"
          aria-modal="true"
          aria-label={t("remainingAiUi.commandDialog")}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-indigo-500/70 via-violet-500/70 to-sky-400/70" />
          <div className="flex items-center gap-3 border-b border-app-border/75 bg-app-surface/70 px-4 py-3.5 backdrop-blur-md">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-500/12 text-indigo-500 ring-1 ring-indigo-500/20">
              <SearchIcon size={16} />
            </span>
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onInputKeyDown}
              placeholder={t("remainingAiUi.commandSearch")}
              className="flex-1 bg-transparent text-sm text-tx-primary outline-none placeholder:text-tx-tertiary"
              autoComplete="off"
              spellCheck={false}
            />
            {loading && <Loader2 size={16} className="animate-spin text-indigo-500" />}
            <kbd className="hidden h-6 items-center rounded-lg border border-app-border/80 bg-app-bg/70 px-2 font-mono text-[10px] text-tx-tertiary sm:inline-flex">
              Esc
            </kbd>
          </div>

          <div ref={listRef} className="max-h-[56vh] overflow-y-auto py-2">
            {!normalizedQuery && !commandOnly && (recentNotes.length > 0 || recentLoading) && (
              <section aria-label={t("remainingAiUi.recentEdits")} data-command-palette-recent="" className="px-2 pb-1">
                <div className="flex items-center justify-between px-2.5 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-wider text-tx-tertiary">
                  <span className="inline-flex items-center gap-1">
                    <Clock size={11} />
                    {t("remainingAiUi.recentEdits")}
                  </span>
                  {recentLoading && <Loader2 size={11} className="animate-spin" />}
                </div>
                <div className="space-y-0.5">
                  {recentNotes.map((item, index) => {
                    const active = index === activeIdx;
                    const isSheet = item.noteType === "sheet" || item.noteType === "excel";
                    const notebookName = item.notebookId ? notebookNameById.get(item.notebookId) : undefined;
                    const formattedDate = formatAppDate(parseServerTime(item.updatedAt));
                    return (
                      <button
                        key={item.id}
                        data-idx={index}
                        data-command-palette-recent-item={item.id}
                        type="button"
                        onMouseEnter={() => setActiveIdx(index)}
                        onClick={() => void openRecentNote(item)}
                        className={[
                          "flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-all",
                          active
                            ? "bg-indigo-500/10 ring-1 ring-indigo-500/25"
                            : "hover:bg-app-hover/70",
                        ].join(" ")}
                      >
                        <span
                          className={[
                            "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
                            isSheet ? "bg-sky-500/12 text-sky-500" : "bg-indigo-500/12 text-indigo-500",
                          ].join(" ")}
                        >
                          {isSheet ? <Table2 size={14} /> : <FileText size={14} />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-tx-primary">
                            {item.title || t("remainingAiUi.untitled")}
                          </span>
                          {notebookName && (
                            <span className="block truncate text-[11px] text-tx-tertiary">
                              {notebookName}
                            </span>
                          )}
                        </span>
                        {formattedDate && (
                          <span className="shrink-0 text-[11px] text-tx-tertiary">
                            {formattedDate}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {visibleCommands.length > 0 && (
              <section
                aria-label={t("remainingAiUi.commands")}
                className={!normalizedQuery && !commandOnly && recentNotes.length > 0 ? "mx-2 mt-1.5 border-t border-app-border/70 pt-1.5" : "px-2"}
              >
                <div className="px-2.5 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-wider text-tx-tertiary">
                  {t("remainingAiUi.commands")}
                </div>
                <div className="space-y-0.5">
                  {visibleCommands.map((command) => (
                    <button
                      key={command.id}
                      type="button"
                      onClick={() => runCommand(command)}
                      className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-all hover:bg-app-hover/85 active:scale-[0.995]"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-app-hover/90 text-tx-secondary ring-1 ring-app-border/60">
                        {command.icon}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-tx-primary">{command.label}</span>
                        <span className="block truncate text-xs text-tx-tertiary">{command.description}</span>
                      </span>
                      {command.shortcut && (
                        <kbd className="hidden shrink-0 rounded-lg border border-app-border/80 bg-app-bg/70 px-2 py-0.5 font-mono text-[10px] text-tx-tertiary sm:inline-flex">
                          {command.shortcut}
                        </kbd>
                      )}
                    </button>
                  ))}
                </div>
              </section>
            )}

            {!commandOnly && results.length > 0 && (
              <div className="mx-2 mt-2 border-t border-app-border/70 px-2.5 pb-1.5 pt-2.5 text-[10px] font-semibold uppercase tracking-wider text-tx-tertiary">
                {t("remainingAiUi.searchResults")}
              </div>
            )}

            {showEmptySearch && visibleCommands.length === 0 && (
              <div className="animate-nowen-fade-in px-4 py-8 text-center text-sm text-tx-tertiary">
                {t("remainingAiUi.noResults", { query })}
              </div>
            )}

            {!normalizedQuery && (
              <div className="mx-2 mt-2 rounded-xl border border-app-border/60 bg-app-bg/50 px-4 py-2.5 text-center text-xs text-tx-tertiary">
                {t("remainingAiUi.commandHint")}
              </div>
            )}

            {results.length > 0 && (
              <div className="space-y-0.5 px-2">
                {results.map((result, index) => {
                  const active = index === activeIdx;
                  const snippetHtml = result.snippetHtml || result.snippet;
                  const isMindmap = result.resourceType === "mindmap";
                  const isSheet = result.resourceType === "sheet" || result.resourceType === "excel";
                  return (
                    <button
                      key={result.id}
                      data-idx={index}
                      type="button"
                      onMouseEnter={() => setActiveIdx(index)}
                      onClick={() => void jumpTo(result)}
                      // 新结果错峰浮现（最多 8 级，约 160ms 内全部开始）；同一条结果跨查询保留时不重播。
                      style={{ animationDelay: `${staggerDelay(index)}s` }}
                      className={[
                        "animate-nowen-rise-in flex w-full items-start gap-3 rounded-xl px-2.5 py-2.5 text-left transition-all",
                        active
                          ? "bg-indigo-500/10 ring-1 ring-indigo-500/25"
                          : "hover:bg-app-hover/70",
                      ].join(" ")}
                    >
                      <span
                        className={[
                          "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
                          isMindmap
                            ? "bg-violet-500/12 text-violet-500"
                            : isSheet
                              ? "bg-sky-500/12 text-sky-500"
                              : "bg-indigo-500/12 text-indigo-500",
                        ].join(" ")}
                      >
                        {isMindmap
                          ? <BrainCircuit size={14} />
                          : isSheet
                            ? <Table2 size={14} />
                            : <FileText size={14} />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="search-result-html truncate text-sm font-medium text-tx-primary">
                          {result.titleHtml ? (
                            <span dangerouslySetInnerHTML={{ __html: sanitizeSearchHtml(result.titleHtml) }} />
                          ) : (
                            highlightTextNode(result.title || t("remainingAiUi.untitled"), query)
                          )}
                        </div>
                        {snippetHtml && (
                          <div
                            className="search-result-html mt-0.5 truncate text-xs text-tx-tertiary"
                            dangerouslySetInnerHTML={{ __html: sanitizeSearchHtml(snippetHtml) }}
                          />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </motion.div>
      </div>
    );
  }, [
    activeIdx,
    commandOnly,
    jumpTo,
    loading,
    notebookNameById,
    normalizedQuery,
    onClose,
    onInputKeyDown,
    open,
    openRecentNote,
    query,
    recentLoading,
    recentNotes,
    results,
    runCommand,
    visibleCommands,
  ]);

  return (
    <>
      <MobileDrawerUxBridge />
      {typeof document !== "undefined" && paletteBody ? createPortal(paletteBody, document.body) : null}
    </>
  );
}
