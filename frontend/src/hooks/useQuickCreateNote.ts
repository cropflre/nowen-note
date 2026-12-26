import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { NEW_NOTE_EVENT, markNewNoteForImmediateEdit } from "@/lib/newNoteImmediateEdit";
import { requestNewNoteTitleFocus } from "@/lib/noteTitleFocus";
import { createNoteWithoutNotebook } from "@/lib/rootDocumentCreate";
import { isRootDocumentNotebookId } from "@/lib/rootDocumentCreatePolicy";
import {
  detectShortcutPlatform,
  detectShortcutSurface,
  isShortcutAllowedInTarget,
  shortcutMatchesEvent,
} from "@/lib/shortcutRegistry";
import { toast } from "@/lib/toast";
import { emitKnowledgeTreeRefresh } from "@/lib/workspaceRefreshBridge";
import { useAppActions, useAppStateRef } from "@/store/AppContext";

/** 快速新建笔记：快捷键、空白页的按钮和桌面菜单共用。 */
export function useQuickCreateNote() {
  const stateRef = useAppStateRef();
  const actions = useAppActions();
  const { t } = useTranslation();
  const creatingRef = useRef(false);

  const quickCreateNote = useCallback(async () => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    const { notebooks, selectedNotebookId } = stateRef.current;
    // 优先放进当前选中的笔记本，否则放进第一个。
    const target = selectedNotebookId || notebooks[0]?.id;
    const title = t("common.untitledNote");
    try {
      const note = target ? await api.createNote({ notebookId: target, title }) : await createNoteWithoutNotebook({ title });
      const notebookId = isRootDocumentNotebookId(note.notebookId) ? null : note.notebookId;
      requestNewNoteTitleFocus();
      markNewNoteForImmediateEdit(note.id);
      actions.setActiveNote(note);
      actions.setSelectedNotebook(notebookId);
      actions.setViewMode(notebookId ? "notebook" : "all");
      actions.setMobileView("editor");
      actions.refreshNotebooks();
      if (!notebookId) emitKnowledgeTreeRefresh("quick-create-note");
    } catch (error) {
      console.error("Quick create note failed:", error);
      toast.error((error as Error)?.message || t("noteList.createFailed"));
    } finally {
      creatingRef.current = false;
    }
  }, [stateRef, actions, t]);

  useEffect(() => {
    const platform = detectShortcutPlatform();
    const surface = detectShortcutSurface();
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shortcutMatchesEvent("new-note", event, platform, surface) || !isShortcutAllowedInTarget("new-note", event.target)) return;
      event.preventDefault();
      // 按住不放会连续触发，只算一次。
      if (!event.repeat) void quickCreateNote();
    };
    const onRequest = () => void quickCreateNote();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(NEW_NOTE_EVENT, onRequest);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(NEW_NOTE_EVENT, onRequest);
    };
  }, [quickCreateNote]);

  return quickCreateNote;
}
