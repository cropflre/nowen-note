import React, { useCallback, useState } from "react";
import { prompt } from "@/components/ui/confirm";
import type { useAppActions } from "@/store/AppContext";
import { api } from "@/lib/api";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { isFolderUnlocked, loadUnlockedFolderIds } from "@/lib/knowledgeTreePassword";
import { revealCreatedKnowledgeTreeNote } from "@/lib/knowledgeTreeCreateVisibility";
import { emitKnowledgeTreeRefresh } from "@/lib/workspaceRefreshBridge";
import { cancelNewNoteTitleFocus, requestNewNoteTitleFocus } from "@/lib/noteTitleFocus";
import type { Note } from "@/types";
import { toast } from "@/lib/toast";
import { markNewNoteForImmediateEdit } from "@/lib/newNoteImmediateEdit";
import type { TFunction } from "i18next";
import type { Setter } from "./types";

interface ChildNoteActionsOptions {
  activeNoteRef: React.MutableRefObject<Note | null>;
  t: TFunction;
  actions: ReturnType<typeof useAppActions>;
  setShowMobileMenu: Setter<boolean>;
}

export function useChildNoteActions({ activeNoteRef, t, actions, setShowMobileMenu }: ChildNoteActionsOptions) {
  const [childTemplateParentId, setChildTemplateParentId] = useState<string | null>(null);
  const [childCreateBusy, setChildCreateBusy] = useState(false);

  const resolveCurrentNoteTreeNode = useCallback(async (): Promise<KnowledgeTreeNode | null> => {
    const note = activeNoteRef.current;
    if (!note) return null;
    try {
      const [owned, shared] = await Promise.allSettled([
        knowledgeTreeApi.list(),
        knowledgeTreeApi.listShared(),
      ]);
      if (owned.status === "rejected") throw owned.reason;
      const allNodes = [
        ...owned.value.nodes,
        ...(shared.status === "fulfilled" ? shared.value.nodes : []),
      ];
      const node = allNodes.find((item) => item.resourceType === "note" && item.resourceId === note.id) || null;
      if (!node) {
        toast.warning(t("mobileLite.editorChildCreate.nodeMissing"));
        return null;
      }
      if (!node.access.capabilities.canCreate) {
        toast.warning(t("mobileLite.editorChildCreate.noPermission"));
        return null;
      }
      if (!isFolderUnlocked(node, loadUnlockedFolderIds())) {
        toast.warning(t("mobileLite.editorChildCreate.lockedParent"));
        return null;
      }
      return node;
    } catch (error) {
      toast.error((error instanceof Error && error.message) || t("noteList.createFailed"));
      return null;
    }
  }, [t, activeNoteRef]);

  const openCreatedChildNote = useCallback(async (noteId: string, parentNodeId: string, createdNodeId?: string) => {
    revealCreatedKnowledgeTreeNote(parentNodeId, createdNodeId);
    emitKnowledgeTreeRefresh("editor-child-note-created");
    actions.refreshNotes();
    actions.refreshNotebooks();
    const createdNote = await api.getNote(noteId);
    markNewNoteForImmediateEdit(createdNote.id);
    actions.setActiveNote(createdNote);
    actions.addNoteToList(createdNote);
    actions.setMobileView("editor");
  }, [actions]);

  const handleCreateChildFromTemplate = useCallback(async () => {
    if (childCreateBusy) return;
    setShowMobileMenu(false);
    setChildCreateBusy(true);
    try {
      const node = await resolveCurrentNoteTreeNode();
      if (!node) return;
      setChildTemplateParentId(node.id);
    } finally {
      setChildCreateBusy(false);
    }
  }, [childCreateBusy, resolveCurrentNoteTreeNode, setShowMobileMenu]);

  const handleCreateChildNote = useCallback(async () => {
    if (childCreateBusy) return;
    setShowMobileMenu(false);
    setChildCreateBusy(true);
    const focusRequestId = requestNewNoteTitleFocus();
    try {
      const node = await resolveCurrentNoteTreeNode();
      if (!node) {
        cancelNewNoteTitleFocus(focusRequestId);
        return;
      }
      const created = await knowledgeTreeApi.create({
        parentId: node.id,
        nodeType: "note",
        title: t("common.untitledNote"),
      });
      await openCreatedChildNote(created.resourceId, node.id, created.id);
    } catch (error) {
      cancelNewNoteTitleFocus(focusRequestId);
      toast.error((error instanceof Error && error.message) || t("noteList.createFailed"));
    } finally {
      setChildCreateBusy(false);
    }
  }, [childCreateBusy, openCreatedChildNote, resolveCurrentNoteTreeNode, t, setShowMobileMenu]);

  const handleCreateChildFolder = useCallback(async () => {
    if (childCreateBusy) return;
    setShowMobileMenu(false);
    const node = await resolveCurrentNoteTreeNode();
    if (!node) return;
    const entered = await prompt({
      title: t("mobileLite.editorChildCreate.folderPromptTitle"),
      placeholder: t("mobileLite.editorChildCreate.folderPromptPlaceholder"),
      confirmText: t("common.confirm"),
    });
    if (!entered?.trim()) return;
    setChildCreateBusy(true);
    try {
      const created = await knowledgeTreeApi.create({
        parentId: node.id,
        nodeType: "folder",
        title: entered.trim(),
      });
      revealCreatedKnowledgeTreeNote(node.id, created.id);
      emitKnowledgeTreeRefresh("editor-child-folder-created");
      actions.refreshNotebooks();
      toast.success(t("mobileLite.editorChildCreate.folderCreated"));
    } catch (error) {
      toast.error((error instanceof Error && error.message) || t("noteList.createFailed"));
    } finally {
      setChildCreateBusy(false);
    }
  }, [actions, childCreateBusy, resolveCurrentNoteTreeNode, t, setShowMobileMenu]);

  return {
    handleCreateChildFromTemplate,
    childCreateBusy,
    handleCreateChildNote,
    handleCreateChildFolder,
    childTemplateParentId,
    setChildTemplateParentId,
    openCreatedChildNote,
  };
}
