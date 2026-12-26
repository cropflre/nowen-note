import { useRef, useState } from "react";
import { api } from "@/lib/api";
import { requestNewNoteTitleFocus } from "@/lib/noteTitleFocus";
import { markNewNoteForImmediateEdit } from "@/lib/newNoteImmediateEdit";
import type { NoteListItem } from "@/types";
import { haptic } from "@/hooks/useCapacitor";
import { toast } from "@/lib/toast";
import { revealCreatedKnowledgeTreeNote } from "@/lib/knowledgeTreeCreateVisibility";
import { emitKnowledgeTreeRefresh } from "@/lib/workspaceRefreshBridge";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { createNoteWithoutNotebook } from "@/lib/rootDocumentCreate";
import type { TFunction } from "i18next";
import type { ListState, ListActions } from "./types";

type NoteKind = "normal" | "markdown" | "plaintext" | "word";

interface ListNoteCreationOptions {
  state: ListState;
  actions: ListActions;
  t: TFunction;
  selectedKnowledgeTreeParentId: string | null | undefined;
}

export function useListNoteCreation({ state, actions, t, selectedKnowledgeTreeParentId }: ListNoteCreationOptions) {
  const [pendingNoteType, setPendingNoteType] = useState<NoteKind | null>(null);
  const [creating, setCreating] = useState(false);
  const inFlight = useRef(false);

  // 两个新建入口和目录确认共用同一个锁，避免首次连点重复创建默认目录。
  const handleCreateNote = async (noteType: NoteKind | "journal" = "normal", targetId?: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setCreating(true);
    try {
      if (targetId && noteType !== "journal") {
        setPendingNoteType(null);
        await createNoteInNotebook(targetId, noteType);
      } else {
        haptic.light();
        await startCreation(noteType);
      }
    } finally {
      inFlight.current = false;
      setCreating(false);
    }
  };

  const startCreation = async (noteType: NoteKind | "journal") => {
    // 今日日记：不需要选择笔记本，直接调用 API
    if (noteType === "journal") {
      await handleOpenTodayJournal();
      return;
    }

    // Android 本地模式首次使用时自动建立默认笔记本，避免把用户卡在空状态。
    if (state.notebooks.length === 0) {
      if (isMobileLocalMode()) {
        try {
          const notebook = await api.createNotebook({ name: "我的笔记", icon: "📒" });
          actions.addNotebook(notebook);
          actions.setSelectedNotebook(notebook.id);
          await createNoteInNotebook(notebook.id, noteType);
        } catch (err: any) {
          toast.error(err?.message || t("common.needNotebookFirst"));
        }
        return;
      }
      if (noteType === "word") toast.warning(t('common.needNotebookFirst'));
      else await createNoteInNotebook(null, noteType);
      return;
    }

    // 决策归属笔记本：
    // 1. 当前已选中某个笔记本 -> 直接归属
    // 2. 标签/收藏视图下，仅一个笔记本 -> 默认归属第一个并提示
    // 3. 所有笔记视图下有多个笔记本 -> 弹出选择器
    let notebookId = state.selectedNotebookId;

    if (!notebookId) {
      if (state.notebooks.length === 1) {
        notebookId = state.notebooks[0].id;
      } else {
        // 多个笔记本，弹选择器让用户决定
        setPendingNoteType(noteType);
        return;
      }
    }

    await createNoteInNotebook(notebookId, noteType);
  };

  // 一键打开/创建今日日记
  const handleOpenTodayJournal = async () => {
    try {
      const result = await api.journals.getOrCreateToday();
      if (!result.existed) {
        toast.success(t("journal.created", { defaultValue: "今日日记已创建" }));
      } else {
        toast.info(t("journal.opened", { defaultValue: "已打开今日日记" }));
      }
      // 打开笔记
      if (!result.existed) markNewNoteForImmediateEdit(result.id);
      actions.setActiveNote(result as any);
      // 如果笔记不在列表中，添加到列表
      actions.addNoteToList({
        id: result.id,
        userId: result.userId,
        title: result.title,
        contentText: result.contentText || "",
        isPinned: result.isPinned || 0,
        isFavorite: result.isFavorite || 0,
        isLocked: result.isLocked || 0,
        isArchived: result.isArchived || 0,
        isTrashed: result.isTrashed || 0,
        version: result.version || 1,
        createdAt: result.createdAt,
        updatedAt: result.updatedAt,
      } as any);
    } catch (err: any) {
      console.error("Failed to open today journal:", err);
      toast.error(err?.message || t("journal.error", { defaultValue: "打开今日日记失败" }));
    }
  };

  // 实际执行创建笔记的逻辑，抽出供选择器回调复用
  // noteType="word" 时：弹文件选择器，走 importDocxAsNote（解析 .docx 为富文本笔记）。
  const createNoteInNotebook = async (
    notebookId: string | null,
    noteType: NoteKind,
  ) => {
    const createNote = (input: { title: string; contentFormat?: "plaintext" | "markdown"; content?: string; contentText?: string }) =>
      notebookId ? api.createNote({ notebookId, ...input }) : createNoteWithoutNotebook(input);
    try {
      let note: any;
      if (noteType === "word" && notebookId) {
        const { pickDocxFile, importDocxAsNote } = await import("@/lib/wordNoteService");
        const file = await pickDocxFile();
        if (!file) return; // 用户取消
        toast.info("正在导入 Word 文档…");
        const result = await importDocxAsNote({ notebookId, file });
        note = result.note;
        toast.success(t("dataManager.importSuccess"));
      } else if (noteType === "plaintext") {
        note = await createNote({ title: t("common.untitledNote"), contentFormat: "plaintext", content: "", contentText: "" });
      } else if (noteType === "markdown") {
        // 新建原生 Markdown 笔记
        note = await createNote({
          title: "无标题 Markdown",
          contentFormat: "markdown",
          content: "# 无标题 Markdown\n\n",
          contentText: "无标题 Markdown",
        });
      } else {
        note = await createNote({ title: t('common.untitledNote') });
      }

      // BUG-FAVORITE-CREATE-01: 收藏视图中新建笔记默认设为收藏
      let isFavorite = note.isFavorite || 0;
      if (state.viewMode === "favorites" && !isFavorite) {
        try {
          const updated = await api.updateNote(note.id, { isFavorite: 1 } as any);
          note = updated;
          isFavorite = 1;
        } catch {
          // 收藏设置失败不阻断创建流程
        }
      }

      if (isMobileLocalMode() && noteType !== "word") requestNewNoteTitleFocus();
      markNewNoteForImmediateEdit(note.id);
      actions.setActiveNote(note);
      actions.addNoteToList({
        id: note.id,
        userId: note.userId,
        title: note.title,
        contentText: note.contentText || "",
        notebookId: note.notebookId,
        workspaceId: note.workspaceId ?? null,
        isPinned: note.isPinned || 0,
        isFavorite,
        isLocked: note.isLocked || 0,
        isArchived: note.isArchived || 0,
        isTrashed: note.isTrashed || 0,
        version: note.version || 1,
        sortOrder: note.sortOrder || 0,
        updatedAt: note.updatedAt,
        createdAt: note.createdAt,
        contentFormat: note.contentFormat,
        colorMark: note.colorMark ?? null,
      } as NoteListItem);
      actions.setMobileView("editor");
      revealCreatedKnowledgeTreeNote(selectedKnowledgeTreeParentId);
      emitKnowledgeTreeRefresh("note-created-from-note-list");
      actions.refreshNotebooks();

      // 若新建发生在「所有笔记/收藏/标签」视图且系统自动选择了归属，提示用户
      if (!state.selectedNotebookId && state.viewMode !== "notebook") {
        const nb = state.notebooks.find((n) => n.id === notebookId);
        if (nb) {
          toast.info(t('noteList.noteCreatedInNotebook', { name: nb.name }));
        }
      }
    } catch (err: any) {
      console.error("创建笔记失败:", err);
      toast.error(err?.message || t('noteList.createFailed'));
    }
  };

  return {
    handleCreateNote,
    creating,
    pickerOpen: pendingNoteType !== null,
    closePicker: () => setPendingNoteType(null),
    pickNotebook: (id: string) => pendingNoteType ? handleCreateNote(pendingNoteType, id) : undefined,
  };
}
