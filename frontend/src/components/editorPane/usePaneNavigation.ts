import { useCallback, useRef, useEffect } from "react";
import type { useAppActions } from "@/store/AppContext";
import { api } from "@/lib/api";
import type { Note } from "@/types";
import { toast } from "@/lib/toast";
import { requestBlockNavigation, subscribeOpenInternalNoteLink } from "@/lib/blockNavigation";
import {
  findActiveEditorScrollContainer,
  getNoteHistorySnapshot,
  pruneNoteFromHistory,
  recordNoteVisit,
  revertPendingNoteHistory,
  stepNoteHistory,
  updateCurrentNoteHistoryScroll,
  updateNoteHistoryTitle,
  useNoteNavigationHistory,
} from "@/lib/noteNavigationHistory";
import {
  detectShortcutPlatform,
  detectShortcutSurface,
  isShortcutAllowedInTarget,
  shortcutMatchesEvent,
} from "@/lib/shortcutRegistry";
import { isImeKeyEvent } from "@/lib/ime";
import type { useNoteLoader } from "@/hooks/useNoteLoader";
import { realtime } from "@/lib/realtime";
import type { useUserPreferences } from "@/hooks/useUserPreferences";
import type { TFunction } from "i18next";

interface PaneNavigationOptions {
  activeNote: Note | null;
  loadNote: ReturnType<typeof useNoteLoader>["loadNote"];
  t: TFunction;
  actions: ReturnType<typeof useAppActions>;
  userPrefs: ReturnType<typeof useUserPreferences>["prefs"];
}

export function usePaneNavigation({ activeNote, loadNote, t, actions, userPrefs }: PaneNavigationOptions) {
  const navHistory = useNoteNavigationHistory();
  const pendingHistoryScrollRef = useRef<{ noteId: string; scrollTop: number } | null>(null);

  const captureCurrentNoteScroll = useCallback(() => {
    const currentId = activeNote?.id;
    if (!currentId) return;
    const scroller = findActiveEditorScrollContainer();
    if (scroller) {
      updateCurrentNoteHistoryScroll(currentId, scroller.scrollTop);
    }
  }, [activeNote?.id]);

  const navigateNoteHistory = useCallback(async (direction: "back" | "forward") => {
    const prevSnapshot = getNoteHistorySnapshot();
    captureCurrentNoteScroll();
    const targetEntry = stepNoteHistory(direction);
    if (!targetEntry) return;
    if (targetEntry.blockId) {
      requestBlockNavigation(targetEntry.noteId, targetEntry.blockId);
    } else if (typeof targetEntry.scrollTop === "number") {
      pendingHistoryScrollRef.current = { noteId: targetEntry.noteId, scrollTop: targetEntry.scrollTop };
    }
    await loadNote({
      noteId: targetEntry.noteId,
      summary: { title: targetEntry.title || t("editor.noteLoading"), notebookId: "" },
      request: () => api.getNote(targetEntry.noteId),
      onSuccess: (target) => {
        actions.setActiveNote(target);
        if (userPrefs.enableNoteTabs) {
          actions.openNoteTab({
            id: target.id,
            title: target.title,
            notebookId: target.notebookId,
            workspaceId: target.workspaceId,
            contentFormat: target.contentFormat,
            isLocked: target.isLocked,
            isTrashed: target.isTrashed,
            updatedAt: target.updatedAt,
          });
        }
      },
      onError: () => {
        pendingHistoryScrollRef.current = null;
        pruneNoteFromHistory(targetEntry.noteId);
        revertPendingNoteHistory(prevSnapshot.index);
        toast.info(t("noteList.routeUnavailableHint"));
      },
    });
  }, [actions, captureCurrentNoteScroll, loadNote, t, userPrefs.enableNoteTabs]);

  useEffect(() => {
    if (!activeNote?.id) return;
    recordNoteVisit({ noteId: activeNote.id, title: activeNote.title });
  }, [activeNote?.id]);

  useEffect(() => {
    if (!activeNote?.id) return;
    updateNoteHistoryTitle(activeNote.id, activeNote.title);
  }, [activeNote?.id, activeNote?.title]);

  useEffect(() => {
    const pending = pendingHistoryScrollRef.current;
    if (!pending || !activeNote?.id || pending.noteId !== activeNote.id) return;
    pendingHistoryScrollRef.current = null;
    const frame = window.requestAnimationFrame(() => {
      const scroller = findActiveEditorScrollContainer();
      if (scroller) scroller.scrollTop = pending.scrollTop;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeNote?.id]);

  useEffect(() => realtime.on("note:deleted", (msg) => {
    if (msg?.id) pruneNoteFromHistory(String(msg.id));
  }), []);

  useEffect(() => {
    const platform = detectShortcutPlatform();
    const surface = detectShortcutSurface();
    if (surface === "android") return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeKeyEvent(event) || event.defaultPrevented) return;
      if (
        isShortcutAllowedInTarget("navigate-back", event.target)
        && shortcutMatchesEvent("navigate-back", event, platform, surface)
      ) {
        if (!getNoteHistorySnapshot().canGoBack) return;
        event.preventDefault();
        event.stopPropagation();
        void navigateNoteHistory("back");
        return;
      }
      if (
        isShortcutAllowedInTarget("navigate-forward", event.target)
        && shortcutMatchesEvent("navigate-forward", event, platform, surface)
      ) {
        if (!getNoteHistorySnapshot().canGoForward) return;
        event.preventDefault();
        event.stopPropagation();
        void navigateNoteHistory("forward");
      }
    };

    const onMouseUp = (event: MouseEvent) => {
      if (event.button === 3 && getNoteHistorySnapshot().canGoBack) {
        event.preventDefault();
        void navigateNoteHistory("back");
      } else if (event.button === 4 && getNoteHistorySnapshot().canGoForward) {
        event.preventDefault();
        void navigateNoteHistory("forward");
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [navigateNoteHistory]);

  useEffect(() => subscribeOpenInternalNoteLink(async ({ noteId }) => {
    captureCurrentNoteScroll();
    await loadNote({
      noteId,
      summary: { title: t("editor.noteLoading"), notebookId: "" },
      request: () => api.getNote(noteId),
      onSuccess: (target) => {
        actions.setActiveNote(target);
        // 正好是当前这篇时地址不变，不会有别处把手机从列表切回编辑页。
        actions.setMobileView("editor");
        if (userPrefs.enableNoteTabs) {
          actions.openNoteTab({
            id: target.id,
            title: target.title,
            notebookId: target.notebookId,
            workspaceId: target.workspaceId,
            contentFormat: target.contentFormat,
            isLocked: target.isLocked,
            isTrashed: target.isTrashed,
            updatedAt: target.updatedAt,
          });
        }
      },
    });
  }), [actions, captureCurrentNoteScroll, loadNote, t, userPrefs.enableNoteTabs]);

  return { navHistory, navigateNoteHistory };
}
