import { useCallback, useState, useEffect, useMemo } from "react";
import type { useApp, useAppActions } from "@/store/AppContext";
import { api } from "@/lib/api";
import type { Note } from "@/types";
import { toast } from "@/lib/toast";
import type { TFunction } from "i18next";
import type { Setter } from "./types";
import { buildTree, findPathById } from "./notebookTree";

interface NoteOrganizationOptions {
  activeNote: Note | null;
  actions: ReturnType<typeof useAppActions>;
  setShowMoveDropdown: Setter<boolean>;
  t: TFunction;
  aiAvailable: boolean;
  setShowSummaryDialog: Setter<boolean>;
  setShowMermaidDialog: Setter<boolean>;
  state: ReturnType<typeof useApp>["state"];
}

export function useNoteOrganization({
  activeNote,
  actions,
  setShowMoveDropdown,
  t,
  aiAvailable,
  setShowSummaryDialog,
  setShowMermaidDialog,
  state,
}: NoteOrganizationOptions) {
  const handleMoveToNotebook = useCallback(async (notebookId: string) => {
    if (!activeNote || notebookId === activeNote.notebookId) return;
    try {
      const updated = await api.updateNote(activeNote.id, { notebookId } as any);
      actions.setActiveNote(updated);
      actions.updateNoteInList({ id: updated.id, notebookId: updated.notebookId });
      actions.updateNoteTab({ id: updated.id, notebookId: updated.notebookId, updatedAt: updated.updatedAt });
      setShowMoveDropdown(false);
      actions.refreshNotebooks();
    } catch (e: any) {
      const msg = String(e?.message || "");
      if (/CROSS_WORKSPACE_MOVE_FORBIDDEN/.test(msg)) {
      toast.error(t("editorOps.crossSpaceMove"));
      } else {
      toast.error(msg || t("editorOps.moveFailed"));
      }
      setShowMoveDropdown(false);
    }
  }, [activeNote, actions, setShowMoveDropdown]);

  const [aiSuggestions, setAiSuggestions] = useState<{
    notebookId: string;
    notebookName: string;
    path: string;
    confidence: number;
    reason: string;
  }[] | null>(null);
  const [aiClassifyLoading, setAiClassifyLoading] = useState(false);

  useEffect(() => {
    setAiSuggestions(null);
  }, [activeNote?.id]);

  const handleAiClassify = useCallback(async () => {
    if (!aiAvailable || !activeNote || aiClassifyLoading) return;
    setAiClassifyLoading(true);
    try {
      const res = await api.aiClassify({ noteId: activeNote.id });
      const filtered = res.suggestions.filter(
        (s) => s.notebookId !== activeNote.notebookId,
      );
      setAiSuggestions(filtered);
      if (filtered.length === 0) {
        toast.info(t("editor.aiClassifyNoSuggestion") || "AI 未找到合适的工作笔记本");
      }
    } catch (e: any) {
      toast.error(e?.message || t("editor.aiClassifyFailed") || "AI 自动分类失败");
    } finally {
      setAiClassifyLoading(false);
    }
  }, [activeNote, aiAvailable, aiClassifyLoading, t]);

  useEffect(() => {
    if (!aiAvailable) {
      setShowSummaryDialog(false);
      setShowMermaidDialog(false);
      setAiSuggestions(null);
    }
  }, [aiAvailable, setShowMermaidDialog, setShowSummaryDialog]);

  const notebookTree = useMemo(() => {
    const srcWs = (activeNote?.workspaceId || null) as string | null;
    const sameWsNotebooks = activeNote
      ? state.notebooks.filter((nb) => (nb.workspaceId || null) === srcWs)
      : state.notebooks;
    return buildTree(sameWsNotebooks);
  }, [state.notebooks, activeNote]);
  const currentPath = useMemo(
    () => findPathById(state.notebooks, activeNote?.notebookId),
    [state.notebooks, activeNote?.notebookId]
  );

  return {
    currentPath,
    notebookTree,
    handleMoveToNotebook,
    handleAiClassify,
    aiClassifyLoading,
    aiSuggestions,
  };
}
