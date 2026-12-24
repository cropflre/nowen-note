import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import appI18n from "@/i18n";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FileText,
  FolderTree,
  Link2,
  Loader2,
  MessageCircle,
  Plus,
  RefreshCw,
  Share2,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";

import { api, getCurrentWorkspace, setCurrentWorkspace } from "@/lib/api";
import { confirm as confirmDialog } from "@/components/ui/confirm";
import DailyJournalContentPreview from "@/components/daily-records/DailyJournalContentPreview";
import JournalArchive from "@/components/JournalArchive";
import ShareModal from "@/components/ShareModal";
import {
  extractJournalPreview,
  formatJournalHeading,
  formatLocalDateKey,
  parseLocalDateKey,
  relativeLocalDateKey,
  shiftLocalDateKey,
  shiftLocalMonthKey,
} from "@/lib/dailyRecords";
import {
  formatAppDateTime,
  localDateRangeToUtcSqlBounds,
  parseServerTime,
} from "@/lib/dateTime";
import { useAppTimeZone } from "@/hooks/useAppTimeZone";
import {
  checkJournalForScope,
  getOrCreateJournalForScope,
  resolveJournalScope,
  type JournalScope,
} from "@/lib/journalScope";
import {
  knowledgeTreeApi,
  type KnowledgeTreeNode,
} from "@/lib/knowledgeTreeApi";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useAppActions } from "@/store/AppContext";
import type { Diary, Note } from "@/types";

interface BacklinkItem {
  sourceNoteId: string;
  sourceBlockId: string | null;
  title: string;
  excerpt: string | null;
  linkText: string | null;
  updatedAt: string;
}

interface DailyJournalViewProps {
  selectedDate: string;
  onDateChange: (dateKey: string) => void;
  onWriteMoment: () => void;
  journalScope: JournalScope;
  onJournalScopeChange: (scope: JournalScope) => void;
  activeWorkspaceId: string | null;
}

function startOfCalendarGrid(dateKey: string): Date {
  const first = parseLocalDateKey(dateKey);
  first.setDate(1);
  const mondayOffset = (first.getDay() + 6) % 7;
  first.setDate(first.getDate() - mondayOffset);
  return first;
}

function buildCalendarDays(dateKey: string): Array<{ key: string; currentMonth: boolean }> {
  const selected = parseLocalDateKey(dateKey);
  const month = selected.getMonth();
  const cursor = startOfCalendarGrid(dateKey);
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(cursor);
    date.setDate(cursor.getDate() + index);
    return { key: formatLocalDateKey(date), currentMonth: date.getMonth() === month };
  });
}

function formatMomentTime(value: string): string {
  const date = parseServerTime(value);
  if (!date) return "";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** 服务端返回的原因是中文：中文界面照常显示，其他语言只说明哪一步失败。 */
function failureText(error: unknown, fallbackKey: string): string {
  const reason = appI18n.language.startsWith("zh") && error instanceof Error ? error.message : "";
  return reason || appI18n.t(fallbackKey);
}

function moodEmoji(value: string): string {
  return ({
    happy: "😊",
    excited: "🥳",
    peaceful: "😌",
    thinking: "🤔",
    tired: "😴",
    sad: "😢",
    angry: "😤",
    sick: "🤒",
    love: "🥰",
    cool: "😎",
    laugh: "🤣",
    shock: "😱",
  } as Record<string, string>)[value] || "💬";
}

function noteListItem(note: Note) {
  return {
    id: note.id,
    userId: note.userId,
    notebookId: note.notebookId,
    workspaceId: note.workspaceId,
    title: note.title,
    contentText: note.contentText || "",
    contentFormat: note.contentFormat,
    isPinned: note.isPinned || 0,
    isFavorite: note.isFavorite || 0,
    isLocked: note.isLocked || 0,
    isArchived: note.isArchived || 0,
    isTrashed: note.isTrashed || 0,
    version: note.version || 0,
    sortOrder: note.sortOrder || 0,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  };
}

export default function DailyJournalView({
  selectedDate,
  onDateChange,
  onWriteMoment,
  journalScope,
  onJournalScopeChange,
  activeWorkspaceId,
}: DailyJournalViewProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const actions = useAppActions();
  const [journal, setJournal] = useState<Note | null>(null);
  const [moments, setMoments] = useState<Diary[]>([]);
  const [backlinks, setBacklinks] = useState<BacklinkItem[]>([]);
  const [children, setChildren] = useState<KnowledgeTreeNode[]>([]);
  const [journalNode, setJournalNode] = useState<KnowledgeTreeNode | null>(null);
  const [journalCanWrite, setJournalCanWrite] = useState(true);
  const [journalRole, setJournalRole] = useState<string>("owner");
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [creatingChild, setCreatingChild] = useState(false);
  const [organizingArchive, setOrganizingArchive] = useState(false);
  const [cleaningArchive, setCleaningArchive] = useState(false);
  const [restoringCleanup, setRestoringCleanup] = useState(false);
  const [lastCleanupId, setLastCleanupId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    try { return localStorage.getItem("nowen.journalArchive.lastCleanupId"); } catch { return null; }
  });
  const [reloadToken, setReloadToken] = useState(0);
  const [subtitleDraft, setSubtitleDraft] = useState("");
  const [subtitleSaving, setSubtitleSaving] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);

  const configuredTimeZone = useAppTimeZone();
  const today = relativeLocalDateKey(0);
  const isToday = selectedDate === today;
  const selectedDateObject = useMemo(() => parseLocalDateKey(selectedDate), [selectedDate]);
  const calendarDays = useMemo(() => buildCalendarDays(selectedDate), [selectedDate]);
  const heading = useMemo(() => formatJournalHeading(selectedDate, locale), [selectedDate, locale]);
  const preview = useMemo(
    () => journal ? extractJournalPreview(journal.content || "", journal.contentText || "") : "",
    [journal],
  );

  const loadDay = useCallback(async () => {
    setLoading(true);
    try {
      const range = localDateRangeToUtcSqlBounds({ from: selectedDate, to: selectedDate });
      const treeWorkspaceId = journalScope.kind === "workspace"
        ? journalScope.workspaceId
        : "personal";
      const [check, momentResult, treeResult] = await Promise.all([
        checkJournalForScope(selectedDate, journalScope),
        api.getDiaryTimeline(
          undefined,
          100,
          range || undefined,
          journalScope.kind === "workspace" ? journalScope.workspaceId : "personal",
        ),
        knowledgeTreeApi.listForWorkspace(treeWorkspaceId).catch(() => ({ nodes: [] as KnowledgeTreeNode[] })),
      ]);

      setMoments(momentResult.items || []);
      setJournalCanWrite(check.canWrite);
      setJournalRole(
        typeof check.role === "string"
          ? check.role
          : journalScope.kind === "workspace" ? "viewer" : "owner",
      );
      if (!check.exists || !check.noteId) {
        setJournal(null);
        setBacklinks([]);
        setChildren([]);
        setJournalNode(null);
        return;
      }

      const note = await api.getNote(check.noteId);
      setJournal(note);

      const node = treeResult.nodes.find(
        (item) => item.resourceType === "note" && item.resourceId === note.id,
      ) || null;
      setJournalNode(node);
      setChildren(node
        ? treeResult.nodes.filter((item) => item.parentId === node.id && item.isDeleted === 0)
        : []);

      try {
        const result = await api.getBacklinks(note.id, 100);
        setBacklinks((result.backlinks || []) as BacklinkItem[]);
      } catch {
        setBacklinks([]);
      }
    } catch (error: any) {
      console.error("[DailyJournalView] load failed:", error);
      toast.error(failureText(error, "dailyRecords.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [journalScope, selectedDate, configuredTimeZone]);

  useEffect(() => {
    void loadDay();
  }, [loadDay, reloadToken]);

  useEffect(() => {
    setSubtitleDraft(
      journal && journal.title && journal.title !== selectedDate
        ? journal.title
        : "",
    );
  }, [journal?.id, journal?.title, selectedDate]);

  const saveSubtitle = useCallback(async () => {
    if (!journal || !journalCanWrite || subtitleSaving) return;
    const nextSubtitle = subtitleDraft.trim().slice(0, 200);
    const nextTitle = nextSubtitle || selectedDate;
    if (journal.title === nextTitle) return;

    setSubtitleSaving(true);
    try {
      const updated = await api.updateNote(journal.id, {
        title: nextTitle,
        version: journal.version,
      });
      setJournal(updated);
      actions.addNoteToList(noteListItem(updated));
      setSubtitleDraft(nextSubtitle);
      setReloadToken((value) => value + 1);
      window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", {
        detail: { reason: "journal-subtitle-updated", noteId: journal.id },
      }));
      toast.success(appI18n.t(nextSubtitle ? "dailyRecords.subtitleSaved" : "dailyRecords.subtitleCleared"));
    } catch (error: any) {
      toast.error(failureText(error, "dailyRecords.subtitleFailed"));
      setSubtitleDraft(journal.title !== selectedDate ? journal.title : "");
    } finally {
      setSubtitleSaving(false);
    }
  }, [actions, journal, journalCanWrite, selectedDate, subtitleDraft, subtitleSaving]);

  const openNote = useCallback((note: Note) => {
    const targetWorkspace = note.workspaceId || "personal";
    if (getCurrentWorkspace() !== targetWorkspace) {
      setCurrentWorkspace(targetWorkspace);
      window.dispatchEvent(new CustomEvent("nowen:workspace-changed", {
        detail: { workspaceId: targetWorkspace },
      }));
    }
    actions.setActiveNote(note);
    actions.setSelectedNotebook(note.notebookId);
    actions.setViewMode("notebook");
    actions.setMobileView("editor");
    actions.addNoteToList(noteListItem(note));
  }, [actions]);

  const createOrOpenJournal = useCallback(async () => {
    setCreating(true);
    try {
      const result = await getOrCreateJournalForScope(selectedDate, journalScope);
      const note = await api.getNote(result.id);
      setJournal(note);
      setJournalCanWrite(result.canWrite);
      openNote(note);
      toast.success(appI18n.t(result.existed
        ? journalScope.kind === "workspace" ? "dailyRecords.openedWorkspace" : "dailyRecords.openedJournal"
        : journalScope.kind === "workspace" ? "dailyRecords.createdWorkspace" : "dailyRecords.createdJournal"));
    } catch (error: any) {
      toast.error(failureText(error, "dailyRecords.createFailed"));
    } finally {
      setCreating(false);
    }
  }, [journalScope, openNote, selectedDate]);

  const organizeArchive = useCallback(async () => {
    setOrganizingArchive(true);
    try {
      const result = await api.journals.organizeArchive();
      window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", {
        detail: { reason: "journal-archive-organized" },
      }));
      setReloadToken((value) => value + 1);
      const skipped = result.skippedInvalidDate + result.skippedWorkspaceJournal;
      const message = result.moved > 0
        ? appI18n.t("dailyRecords.organizedCount", { moved: result.moved, folders: result.foldersCreated })
        : result.organized > 0
          ? appI18n.t("dailyRecords.alreadyOrganized")
          : appI18n.t("dailyRecords.nothingToOrganize");
      toast.success(skipped > 0 ? appI18n.t("dailyRecords.organizeSkipped", { message, count: skipped }) : message);
    } catch (error: any) {
      toast.error(failureText(error, "dailyRecords.organizeFailed"));
    } finally {
      setOrganizingArchive(false);
    }
  }, []);

  const cleanupLegacyArchive = useCallback(async () => {
    setCleaningArchive(true);
    try {
      const preview = await api.journals.previewArchiveCleanup();
      if (preview.candidateCount === 0) {
        toast.info(preview.blockedCount > 0
          ? appI18n.t("dailyRecords.cleanupBlocked", { count: preview.blockedCount })
          : appI18n.t("dailyRecords.cleanupEmpty"));
        return;
      }

      const visibleNames = preview.candidates.slice(0, 6).map((item) => `• ${item.name}`).join("\n");
      const remaining = preview.candidateCount > 6 ? `\n• ${appI18n.t("dailyRecords.cleanupMore", { count: preview.candidateCount - 6 })}` : "";
      const blocked = preview.blockedCount > 0
        ? `\n\n${appI18n.t("dailyRecords.cleanupSkipBlocked", { count: preview.blockedCount })}`
        : "";
      const confirmed = await confirmDialog({
        title: appI18n.t("dailyRecords.cleanupConfirm", { count: preview.candidateCount }),
        description: `${visibleNames}${remaining}${blocked}\n\n${appI18n.t("dailyRecords.cleanupSafety")}`,
        confirmText: appI18n.t("dailyRecords.safeCleanup"),
        cancelText: appI18n.t("common.cancel"),
        danger: true,
      });
      if (!confirmed) return;

      const result = await api.journals.cleanupArchive({
        previewToken: preview.previewToken,
        candidateIds: preview.candidates.map((item) => item.id),
      });
      if (result.cleaned > 0) {
        setLastCleanupId(result.cleanupId);
        try { localStorage.setItem("nowen.journalArchive.lastCleanupId", result.cleanupId); } catch {}
      }
      window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", {
        detail: { reason: "journal-archive-cleaned" },
      }));
      setReloadToken((value) => value + 1);
      toast.success(result.cleaned > 0
        ? appI18n.t("dailyRecords.cleanedCount", { count: result.cleaned })
        : appI18n.t("dailyRecords.alreadyCleaned"));
    } catch (error: any) {
      if (error?.status === 409 || /状态已经变化|STALE_PREVIEW/i.test(String(error?.message || ""))) {
        toast.info(appI18n.t("dailyRecords.cleanupChanged"));
      } else {
        toast.error(failureText(error, "dailyRecords.cleanupFailed"));
      }
    } finally {
      setCleaningArchive(false);
    }
  }, []);

  const restoreLegacyArchiveCleanup = useCallback(async () => {
    if (!lastCleanupId) return;
    setRestoringCleanup(true);
    try {
      const result = await api.journals.restoreArchiveCleanup(lastCleanupId);
      if (result.restored > 0 || result.alreadyActive > 0) {
        setLastCleanupId(null);
        try { localStorage.removeItem("nowen.journalArchive.lastCleanupId"); } catch {}
      }
      window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", {
        detail: { reason: "journal-archive-cleanup-restored" },
      }));
      setReloadToken((value) => value + 1);
      toast.success(result.restored > 0
        ? appI18n.t("dailyRecords.restoredCount", { count: result.restored })
        : appI18n.t("dailyRecords.alreadyRestored"));
    } catch (error: any) {
      toast.error(failureText(error, "dailyRecords.restoreFailed"));
    } finally {
      setRestoringCleanup(false);
    }
  }, [lastCleanupId]);

  const createChildPage = useCallback(async () => {
    if (!journalCanWrite) {
      toast.info(appI18n.t("dailyRecords.cannotCreateSubpage"));
      return;
    }
    if (!journalNode) {
      toast.info(appI18n.t("dailyRecords.createJournalFirst"));
      return;
    }
    setCreatingChild(true);
    try {
      const targetWorkspaceId = journalScope.kind === "workspace"
        ? journalScope.workspaceId
        : "personal";
      const node = await knowledgeTreeApi.createForWorkspace(targetWorkspaceId, {
        parentId: journalNode.id,
        nodeType: "note",
        title: "新建子页面", // Stored default title; existing and new note content stay independent of UI language.
      });
      window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", {
        detail: { reason: "daily-record-child-created" },
      }));
      const note = await api.getNote(node.resourceId);
      openNote(note);
      toast.success(appI18n.t("dailyRecords.subpageCreated"));
    } catch (error: any) {
      toast.error(failureText(error, "dailyRecords.subpageFailed"));
    } finally {
      setCreatingChild(false);
    }
  }, [journalCanWrite, journalNode, journalScope, openNote]);

  const openLinkedNote = useCallback(async (noteId: string) => {
    try {
      const note = await api.getNote(noteId);
      openNote(note);
    } catch (error: unknown) {
      toast.error(failureText(error, "dailyRecords.openLinkedFailed"));
    }
  }, [openNote]);

  const monthLabel = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" }).format(selectedDateObject);
  const yearLabel = new Intl.DateTimeFormat(locale, { year: "numeric" }).format(selectedDateObject);
  const weekdays = Array.from({ length: 7 }, (_, index) => new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" })
    .format(new Date(Date.UTC(2024, 0, index + 1))));

  if (loading) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center bg-gradient-to-br from-app-bg via-app-bg to-indigo-500/[0.04]">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-app-border/75 bg-app-surface/85 shadow-sm backdrop-blur-md">
          <Loader2 size={22} className="animate-spin text-accent-primary" />
        </div>
      </div>
    );
  }

  return (
    <>
    <div className="min-h-0 min-w-0 flex-1 overflow-auto bg-gradient-to-br from-app-bg via-app-bg to-indigo-500/[0.03] dark:to-indigo-500/[0.06]">
      <div className="mx-auto grid w-full max-w-[1320px] grid-cols-1 gap-4 px-3 py-4 sm:gap-5 sm:px-5 sm:py-6 xl:grid-cols-[minmax(0,1fr)_328px] xl:px-6">
        <main className="min-w-0 space-y-5">
          {activeWorkspaceId && (
            <div
              data-journal-scope-switch=""
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-app-border/75 bg-app-surface/85 px-4 py-3 shadow-sm backdrop-blur-md"
            >
              <div>
                <div className="text-xs font-bold text-tx-primary">{t("dailyRecords.scope")}</div>
                <div className="mt-0.5 text-[11px] text-tx-tertiary">{t("dailyRecords.scopeHint")}</div>
              </div>
              <div className="flex rounded-xl border border-app-border/65 bg-app-hover/70 p-1">
                <button
                  type="button"
                  onClick={() => onJournalScopeChange(resolveJournalScope("personal"))}
                  className={cn(
                    "rounded-lg px-3 py-1.5 text-xs font-semibold transition-all",
                    journalScope.kind === "personal"
                      ? "bg-app-surface text-accent-primary shadow-sm ring-1 ring-accent-primary/20"
                      : "text-tx-tertiary hover:text-tx-primary",
                  )}
                >
                  {t("dailyRecords.personalJournal")}
                </button>
                <button
                  type="button"
                  onClick={() => onJournalScopeChange(resolveJournalScope(activeWorkspaceId))}
                  className={cn(
                    "rounded-lg px-3 py-1.5 text-xs font-semibold transition-all",
                    journalScope.kind === "workspace"
                      ? "bg-app-surface text-accent-primary shadow-sm ring-1 ring-accent-primary/20"
                      : "text-tx-tertiary hover:text-tx-primary",
                  )}
                >
                  {t("dailyRecords.workspaceJournal")}
                </button>
              </div>
            </div>
          )}
          <div className="flex items-center gap-2 rounded-2xl border border-app-border/75 bg-app-surface/85 p-1.5 shadow-sm backdrop-blur-md">
            <button
              type="button"
              onClick={() => onDateChange(shiftLocalDateKey(selectedDate, -1))}
              className="flex items-center gap-1 rounded-xl px-3 py-2 text-xs font-medium text-tx-secondary transition-all hover:bg-app-hover hover:text-tx-primary active:scale-95"
            >
              <ArrowLeft size={13} /> {t("dailyRecords.previousDay")}
            </button>
            <button
              type="button"
              onClick={() => onDateChange(today)}
              className="mx-auto rounded-xl bg-accent-primary/10 px-4 py-1.5 text-xs font-semibold text-accent-primary ring-1 ring-inset ring-accent-primary/20 transition-all hover:bg-accent-primary/18 active:scale-95"
            >
              {t("diary.today")}
            </button>
            <button
              type="button"
              onClick={() => onDateChange(shiftLocalDateKey(selectedDate, 1))}
              className="flex items-center gap-1 rounded-xl px-3 py-2 text-xs font-medium text-tx-secondary transition-all hover:bg-app-hover hover:text-tx-primary active:scale-95"
            >
              {t("dailyRecords.nextDay")} <ArrowRight size={13} />
            </button>
          </div>

          <section>
            <div className="mb-3 flex items-center gap-2">
              <h2 className="min-w-0 flex-1 text-lg font-bold tracking-tight text-tx-primary sm:text-2xl">
                {heading.split(" ").map((part, index) => <React.Fragment key={index}>{index > 0 && " "}<span className="inline-block whitespace-nowrap">{part}</span></React.Fragment>)}
                {isToday && <span className="ml-2 inline-block rounded-full bg-gradient-to-r from-indigo-500/15 to-violet-500/15 px-2.5 py-0.5 align-middle text-xs font-semibold text-accent-primary ring-1 ring-inset ring-accent-primary/20">{t("diary.today")}</span>}
              </h2>
              <div data-daily-journal-actions="" className="flex shrink-0 items-center gap-1.5">
                {journalScope.kind === "personal" && (
                  <>
                <button
                  type="button"
                  onClick={() => void organizeArchive()}
                  disabled={organizingArchive}
                  className="ml-auto flex items-center gap-1.5 rounded-xl border border-app-border/80 bg-app-surface/85 px-2.5 py-1.5 text-xs font-medium text-tx-secondary shadow-sm transition-all hover:-translate-y-[1px] hover:border-accent-primary/40 hover:text-tx-primary disabled:opacity-60"
                  title={t("dailyRecords.organizeHint")}
                >
                  {organizingArchive ? <Loader2 size={14} className="animate-spin" /> : <FolderTree size={14} />}
                  <span className="hidden sm:inline">{t("dailyRecords.organize")}</span>
                </button>
                  </>
                )}
                {journalScope.kind === "personal" && (
                <button
                  type="button"
                  onClick={() => void cleanupLegacyArchive()}
                  disabled={cleaningArchive || organizingArchive}
                  className="flex items-center gap-1.5 rounded-xl border border-app-border/80 bg-app-surface/85 px-2.5 py-1.5 text-xs font-medium text-tx-secondary shadow-sm transition-all hover:-translate-y-[1px] hover:border-accent-primary/40 hover:text-tx-primary disabled:opacity-60"
                  title={t("dailyRecords.cleanupHint")}
                >
                  {cleaningArchive ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                  <span className="hidden lg:inline">{t("dailyRecords.cleanup")}</span>
                </button>
                )}
                {journalScope.kind === "personal" && lastCleanupId && (
                  <button
                    type="button"
                    onClick={() => void restoreLegacyArchiveCleanup()}
                    disabled={restoringCleanup}
                    className="flex items-center gap-1.5 rounded-xl border border-accent-primary/30 bg-accent-primary/10 px-2.5 py-1.5 text-xs font-semibold text-accent-primary shadow-sm transition-all hover:bg-accent-primary/18 disabled:opacity-60"
                    title={t("dailyRecords.undoCleanupHint")}
                  >
                    {restoringCleanup ? <Loader2 size={14} className="animate-spin" /> : <Undo2 size={14} />}
                    <span className="hidden lg:inline">{t("dailyRecords.undoCleanup")}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setReloadToken((value) => value + 1)}
                  className="rounded-xl border border-app-border/75 bg-app-surface/85 p-2 text-tx-tertiary shadow-sm transition-all hover:border-accent-primary/40 hover:text-tx-primary active:scale-95"
                  title={t("dailyRecords.refresh")}
                >
                  <RefreshCw size={15} />
                </button>
              </div>
            </div>

            <div className="overflow-hidden rounded-[24px] border border-app-border/75 bg-app-surface/88 shadow-[0_12px_36px_-22px_rgba(15,23,42,0.16)] backdrop-blur-md dark:shadow-[0_16px_42px_-22px_rgba(0,0,0,0.6)]">
              <div className="flex items-center justify-between border-b border-app-border/70 px-4 py-3.5 sm:px-5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-bold text-tx-primary">
                    <span className="inline-flex h-7 w-7 items-center justify-center rounded-xl bg-indigo-500/12 text-accent-primary ring-1 ring-inset ring-accent-primary/20">
                      <BookOpen size={14} />
                    </span>
                    {t(isToday ? "journal.todayJournal" : "dailyRecords.dateJournal")}
                  </div>
                  <div className="mt-1 truncate text-[10px] text-tx-tertiary">
                    {t(journalScope.kind === "workspace" ? "dailyRecords.workspaceJournal" : "dailyRecords.personalJournal")} / {yearLabel} / {monthLabel} / {selectedDate}
                  </div>
                </div>
                {journal && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShareOpen(true)}
                      className="flex items-center gap-1.5 rounded-xl border border-app-border/80 bg-app-bg/80 px-2.5 py-1.5 text-xs font-medium text-tx-secondary shadow-sm transition-all hover:border-accent-primary/40 hover:text-tx-primary"
                      title={t("dailyRecords.shareJournal")}
                    >
                      <Share2 size={13} />
                      <span className="hidden sm:inline">{t("common.share")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void createOrOpenJournal()}
                      disabled={creating}
                      className="rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm shadow-indigo-500/25 transition-all hover:-translate-y-[1px] hover:from-indigo-500 hover:to-violet-500 active:translate-y-[0.5px] disabled:opacity-60"
                    >
                      {t("dailyRecords.openEditor")}
                    </button>
                  </div>
                )}
              </div>
              {journal ? (
                <div className="min-h-[190px]">
                  <div className="border-b border-app-border/65 px-5 py-3.5">
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <label htmlFor="journal-subtitle" className="text-[11px] font-semibold text-tx-secondary">
                        {t("dailyRecords.subtitle")}
                      </label>
                      {subtitleSaving && (
                        <span className="flex items-center gap-1 text-[10px] text-tx-tertiary">
                          <Loader2 size={10} className="animate-spin" /> {t("common.saving")}
                        </span>
                      )}
                    </div>
                    {journalCanWrite ? (
                      <input
                        id="journal-subtitle"
                        value={subtitleDraft}
                        onChange={(event) => setSubtitleDraft(event.target.value)}
                        onBlur={() => void saveSubtitle()}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            event.currentTarget.blur();
                          }
                        }}
                        maxLength={200}
                        placeholder={t("dailyRecords.subtitlePlaceholder")}
                        className="h-9 w-full rounded-xl border border-app-border/80 bg-app-bg/85 px-3.5 text-sm text-tx-primary outline-none placeholder:text-tx-tertiary/70 transition-all focus:border-accent-primary/60 focus:ring-4 focus:ring-accent-primary/12"
                      />
                    ) : (
                      <p className="text-sm text-tx-secondary">
                        {journal.title !== selectedDate ? journal.title : t("dailyRecords.noSubtitle")}
                      </p>
                    )}
                  </div>
                  {preview ? (
                    <DailyJournalContentPreview
                      note={journal}
                      onOpenEditor={() => void createOrOpenJournal()}
                      className={creating ? "pointer-events-none opacity-70" : undefined}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => void createOrOpenJournal()}
                      disabled={creating}
                      className="flex min-h-[150px] w-full flex-col items-center justify-center px-5 py-6 text-center transition-colors hover:bg-app-hover/25 disabled:opacity-70"
                    >
                      <span className="mb-2.5 inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-500/12 text-accent-primary ring-1 ring-indigo-500/20">
                        <Sparkles size={20} />
                      </span>
                      <p className="text-sm font-semibold text-tx-secondary">{t("dailyRecords.emptyBody")}</p>
                      <p className="mt-1 text-xs text-tx-tertiary">{t("dailyRecords.emptyBodyHint")}</p>
                    </button>
                  )}
                  <div className="flex items-center gap-2 border-t border-app-border/65 px-5 py-3 text-[11px] text-tx-tertiary">
                    <Clock3 size={12} />
                    <span>{journal.updatedAt ? t("dailyRecords.updatedAt", { date: formatAppDateTime(journal.updatedAt) }) : ""}</span>
                  </div>
                </div>
              ) : (
                <div className="flex min-h-[210px] flex-col items-center justify-center px-5 py-8 text-center">
                  <span className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-500/12 text-accent-primary ring-1 ring-indigo-500/20">
                    <BookOpen size={24} />
                  </span>
                  <p className="text-sm font-bold text-tx-primary">{t("dailyRecords.noJournal")}</p>
                  <p className="mt-1 text-xs text-tx-tertiary">{t("dailyRecords.noJournalHint")}</p>
                  <button
                    type="button"
                    onClick={() => void createOrOpenJournal()}
                    disabled={creating || !journalCanWrite}
                    className="mt-4 flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2 text-xs font-semibold text-white shadow-md shadow-indigo-500/25 transition-all hover:-translate-y-[1px] hover:from-indigo-500 hover:to-violet-500 active:translate-y-[0.5px] disabled:opacity-60"
                  >
                    {creating ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
                    {t(journalCanWrite ? "dailyRecords.createJournal" : "dailyRecords.readOnly")}
                  </button>
                </div>
              )}
            </div>
          </section>

          <section>
            <div className="mb-2.5 flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-bold text-tx-primary">
                <MessageCircle size={16} className="text-violet-500" /> {t("dailyRecords.dayMoments")}
              </h3>
              <button type="button" onClick={onWriteMoment} className="rounded-lg px-2 py-1 text-xs font-semibold text-accent-primary transition-colors hover:bg-accent-primary/10">{t("dailyRecords.writeMoment")}</button>
            </div>
            <div className="overflow-hidden rounded-[22px] border border-app-border/75 bg-app-surface/85 shadow-sm backdrop-blur-md">
              {moments.length === 0 ? (
                <button type="button" onClick={onWriteMoment} className="flex w-full flex-col items-center justify-center px-5 py-10 text-center transition-colors hover:bg-app-hover/25">
                  <span className="mb-2.5 inline-flex h-10 w-10 items-center justify-center rounded-2xl bg-violet-500/12 text-violet-500 ring-1 ring-violet-500/20">
                    <MessageCircle size={20} />
                  </span>
                  <span className="text-sm font-medium text-tx-secondary">{t("dailyRecords.emptyMoments")}</span>
                  <span className="mt-1 text-xs text-tx-tertiary">{t("dailyRecords.emptyMomentsHint")}</span>
                </button>
              ) : moments.map((item, index) => (
                <div key={item.id} className={cn("flex items-start gap-3 px-5 py-3.5 transition-colors hover:bg-app-hover/35", index > 0 && "border-t border-app-border/65")}>
                  <span className="w-12 shrink-0 pt-0.5 font-mono text-xs tabular-nums text-tx-tertiary">{formatMomentTime(item.createdAt)}</span>
                  <span className="text-base">{moodEmoji(item.mood)}</span>
                  <p className="min-w-0 flex-1 whitespace-pre-wrap text-sm leading-6 text-tx-secondary">{item.contentText || t("dailyRecords.mediaRecord")}</p>
                  {(item.media?.length || item.images?.length) ? (
                    <span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-300">{t("dailyRecords.hasMedia")}</span>
                  ) : null}
                </div>
              ))}
            </div>
          </section>

          <section>
            <h3 className="mb-2.5 flex items-center gap-2 text-sm font-bold text-tx-primary">
              <Link2 size={16} className="text-accent-primary" /> {t("dailyRecords.backlinks")}
            </h3>
            <div className="overflow-hidden rounded-[22px] border border-app-border/75 bg-app-surface/85 shadow-sm backdrop-blur-md">
              {!journal || backlinks.length === 0 ? (
                <div className="px-5 py-9 text-center text-xs text-tx-tertiary">
                  {t("dailyRecords.emptyBacklinks")}
                </div>
              ) : backlinks.slice(0, 8).map((item, index) => (
                <button
                  key={`${item.sourceNoteId}-${item.sourceBlockId || index}`}
                  type="button"
                  onClick={() => void openLinkedNote(item.sourceNoteId)}
                  className={cn("flex w-full items-center gap-3 px-5 py-3.5 text-left transition-colors hover:bg-app-hover/60", index > 0 && "border-t border-app-border/65")}
                >
                  <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-500/12 text-accent-primary ring-1 ring-inset ring-accent-primary/20">
                    <FileText size={14} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-tx-primary">{item.title || t("common.untitledNote")}</div>
                    <div className="mt-0.5 truncate text-[11px] text-tx-tertiary">{item.excerpt || item.linkText || t("dailyRecords.backlinkReference")}</div>
                  </div>
                </button>
              ))}
            </div>
          </section>
        </main>

        <aside className="space-y-4">
          {journalScope.kind === "personal" && (
            <section className="rounded-[22px] border border-app-border/75 bg-app-surface/85 p-4 shadow-sm backdrop-blur-md">
              <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-tx-primary">
                <BookOpen size={15} className="text-accent-primary" /> {t("dailyRecords.archive")}
              </h3>
              <JournalArchive
                selectedDate={selectedDate}
                onSelectDate={onDateChange}
                refreshToken={reloadToken}
              />
            </section>
          )}

          <section className="rounded-[22px] border border-app-border/75 bg-app-surface/85 p-4 shadow-sm backdrop-blur-md">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-bold text-tx-primary"><CalendarDays size={15} className="text-accent-primary" /> {t("dailyRecords.calendar")}</h3>
              <div className="flex items-center gap-1">
                <button type="button" aria-label={t("dailyRecords.previousMonth")} onClick={() => onDateChange(shiftLocalMonthKey(selectedDate, -1))} className="rounded-lg p-1 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"><ChevronLeft size={14} /></button>
                <button type="button" aria-label={t("dailyRecords.nextMonth")} onClick={() => onDateChange(shiftLocalMonthKey(selectedDate, 1))} className="rounded-lg p-1 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"><ChevronRight size={14} /></button>
              </div>
            </div>
            <div className="mb-3 text-sm font-semibold text-tx-primary">{monthLabel}</div>
            <div className="grid grid-cols-7 gap-1 text-center text-[10px] text-tx-tertiary">
              {weekdays.map((day, index) => <span key={index} className="py-1 font-semibold">{day}</span>)}
              {calendarDays.map((day) => {
                const date = parseLocalDateKey(day.key);
                const active = day.key === selectedDate;
                return (
                  <button
                    key={day.key}
                    type="button"
                    onClick={() => onDateChange(day.key)}
                    className={cn(
                      "aspect-square rounded-xl text-[11px] font-medium transition-all",
                      active ? "bg-gradient-to-br from-indigo-600 to-violet-600 text-white font-bold shadow-sm shadow-indigo-500/30" : day.currentMonth ? "text-tx-secondary hover:bg-app-hover" : "text-tx-tertiary/40 hover:bg-app-hover",
                    )}
                  >
                    {date.getDate()}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="rounded-[22px] border border-app-border/75 bg-app-surface/85 p-4 shadow-sm backdrop-blur-md">
            <h3 className="mb-3 text-sm font-bold text-tx-primary">{t("dailyRecords.overview")}</h3>
            <div className="grid grid-cols-2 gap-2.5">
              {[
                { icon: <MessageCircle size={15} />, value: moments.length, label: t("dailyRecords.momentCount"), tone: "bg-violet-500/12 text-violet-600 dark:text-violet-300" },
                { icon: <BookOpen size={15} />, value: preview.length, label: t("dailyRecords.journalChars"), tone: "bg-indigo-500/12 text-indigo-600 dark:text-indigo-300" },
                { icon: <Link2 size={15} />, value: backlinks.length, label: t("dailyRecords.relatedPages"), tone: "bg-sky-500/12 text-sky-600 dark:text-sky-300" },
                { icon: <FileText size={15} />, value: children.length, label: t("dailyRecords.subpages"), tone: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300" },
              ].map((item) => (
                <div key={item.label} className="rounded-2xl border border-app-border/65 bg-app-bg/70 p-3 shadow-sm">
                  <span className={cn("inline-flex h-7 w-7 items-center justify-center rounded-xl", item.tone)}>{item.icon}</span>
                  <div className="mt-2 font-mono text-lg font-bold tabular-nums text-tx-primary">{item.value}</div>
                  <div className="text-[10px] font-medium text-tx-tertiary">{item.label}</div>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-[22px] border border-app-border/75 bg-app-surface/85 p-4 shadow-sm backdrop-blur-md">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-bold text-tx-primary">{t("dailyRecords.subpages")}</h3>
              <button type="button" aria-label={t("dailyRecords.addSubpage")} onClick={() => void createChildPage()} disabled={creatingChild} className="rounded-xl bg-accent-primary/10 p-1.5 text-accent-primary transition-colors hover:bg-accent-primary/20 disabled:opacity-50">
                {creatingChild ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
              </button>
            </div>
            {children.length === 0 ? (
              <button
                type="button"
                onClick={() => void createChildPage()}
                disabled={!journalCanWrite}
                className="w-full rounded-2xl border border-dashed border-app-border/80 bg-app-bg/50 px-3 py-5 text-xs text-tx-tertiary transition-colors hover:border-accent-primary/40 hover:bg-app-hover/60 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {t(journalCanWrite ? "dailyRecords.emptySubpages" : "dailyRecords.readOnlySubpages")}
              </button>
            ) : (
              <div className="space-y-1">
                {children.slice(0, 8).map((child) => (
                  <button key={child.id} type="button" onClick={() => void openLinkedNote(child.resourceId)} className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-tx-secondary transition-colors hover:bg-app-hover hover:text-tx-primary">
                    <FileText size={13} className="text-accent-primary" />
                    <span className="min-w-0 flex-1 truncate">{child.title}</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>

      {shareOpen && journal && (
        <ShareModal
          noteId={journal.id}
          noteTitle={journal.title !== selectedDate ? journal.title : selectedDate}
          onClose={() => setShareOpen(false)}
        />
      )}
    </>
  );
}
