import React, { useState } from "react";
import type { useContextMenu } from "@/hooks/useContextMenu";
import type { useUserPreferences } from "@/hooks/useUserPreferences";
import { api } from "@/lib/api";
import type { NoteListItem } from "@/types";
import { haptic } from "@/hooks/useCapacitor";
import { toast } from "@/lib/toast";
import { exportSingleNote, exportSingleNoteAsPDF, exportNoteAsImage } from "@/lib/exportServiceLazy";
import { exportSingleNoteAsHtml } from "@/lib/exportServiceLazy";
import { confirm, prompt } from "@/components/ui/confirm";
import { rememberLastMoveNotebook } from "@/lib/moveNoteMemory";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { pushExcelAppPath } from "@/lib/excelDeepLink";
import { pushSheetAppPath } from "@/lib/sheetDeepLink";
import { noteTemplatesApi } from "@/lib/noteTemplatesApi";
import { defaultInlineCreateTitle, type KnowledgeTreeInlineCreateKind } from "@/lib/knowledgeTreeInlineCreate";
import { convertNoteContent, getNoteFormatConversionTarget, requestActiveNoteFormatConversion } from "@/lib/noteFormatConversion";
import { revealCreatedKnowledgeTreeNote } from "@/lib/knowledgeTreeCreateVisibility";
import { emitKnowledgeTreeRefresh } from "@/lib/workspaceRefreshBridge";
import { pushMindMapAppPath } from "@/lib/mindMapDeepLink";
import { isNoteColorMark } from "@/lib/noteColorMark";
import type { TFunction } from "i18next";
import type { ListState, ListActions, Setter, ShareTarget } from "./types";

interface NoteContextActionsOptions {
  folderTreeNodes: KnowledgeTreeNode[];
  t: TFunction;
  actions: ListActions;
  handleSelectNote: (noteId: string, event?: React.MouseEvent) => Promise<void>;
  state: ListState;
  menu: ReturnType<typeof useContextMenu>["menu"];
  closeMenu: () => void;
  setContextShareNote: Setter<ShareTarget | null>;
  userPrefs: ReturnType<typeof useUserPreferences>;
  selectedIds: Set<string>;
  setSelectedIds: Setter<Set<string>>;
  setLastClickedId: Setter<string | null>;
  fetchNotes: () => Promise<void>;
}

export function useNoteContextActions({
  folderTreeNodes,
  t,
  actions,
  handleSelectNote,
  state,
  menu,
  closeMenu,
  setContextShareNote,
  userPrefs,
  selectedIds,
  setSelectedIds,
  setLastClickedId,
  fetchNotes,
}: NoteContextActionsOptions) {
  const [contextPermissionsNode, setContextPermissionsNode] = useState<KnowledgeTreeNode | null>(null);

  const [contextTemplateParent, setContextTemplateParent] = useState<{ parentId: string | null } | null>(null);
  const [contextEncryptedParent, setContextEncryptedParent] = useState<{ parentId: string | null } | null>(null);

  // moveModal 新增 sourceWorkspaceId：源笔记所在工作区（null = 个人空间）。
  // 后端已强制"源/目标同 workspace"，这里把 UI 候选也按同一规则过滤，避免让用户
  // 选到必然会被 400 拒绝的跨空间笔记本。
  const [moveModal, setMoveModal] = useState<{
    noteIds: string[];
    noteTitle: string;
    notebookId: string;
    sourceWorkspaceId: string | null;
  } | null>(null);

  const loadContextTreeNode = async (noteId: string): Promise<KnowledgeTreeNode> => {
    const cached = folderTreeNodes.find((node) => (
      node.resourceType === "note" && node.resourceId === noteId && node.isDeleted !== 1
    ));
    if (cached) return cached;

    const [ownedResult, sharedResult] = await Promise.allSettled([
      knowledgeTreeApi.list(),
      knowledgeTreeApi.listShared(),
    ]);
    const nodes = [
      ...(ownedResult.status === "fulfilled" ? ownedResult.value.nodes : []),
      ...(sharedResult.status === "fulfilled" ? sharedResult.value.nodes : []),
    ];
    const found = nodes.find((node) => (
      node.resourceType === "note" && node.resourceId === noteId && node.isDeleted !== 1
    ));
    if (!found) throw new Error("未找到笔记对应的知识树节点");
    return found;
  };

  const createFromContextNote = async (
    noteId: string,
    kind: KnowledgeTreeInlineCreateKind,
  ) => {
    const sourceNode = await loadContextTreeNode(noteId);
    const title = kind === "note" ? t("common.untitledNote") : defaultInlineCreateTitle(kind);
    const payload = {
      parentId: sourceNode.id,
      nodeType: (kind === "plaintext" ? "note" : kind) as "folder" | "note" | "markdown" | "word" | "ppt" | "mindmap" | "sheet" | "excel",
      ...(kind === "plaintext" ? { contentFormat: "plaintext" as const } : {}),
      title,
    };
    const created = sourceNode.workspaceId
      ? await knowledgeTreeApi.createForWorkspace(sourceNode.workspaceId, payload)
      : await knowledgeTreeApi.create(payload);

    actions.setSelectedKnowledgeTreeParent(sourceNode.id);
    revealCreatedKnowledgeTreeNote(sourceNode.id, created.id);
    emitKnowledgeTreeRefresh("note-context-menu-created");
    actions.refreshNotes();
    actions.refreshNotebooks();

    if (kind === "mindmap") {
      pushMindMapAppPath(created.resourceId);
      actions.setMobileView("editor");
    } else if (kind === "excel") {
      pushExcelAppPath(created.resourceId);
      actions.setMobileView("editor");
    } else if (created.resourceType === "note") {
      await handleSelectNote(created.resourceId);
    } else {
      toast.success(t("fileManager.folderCreated"));
    }
  };

  const convertContextNote = async (noteId: string) => {
    const current = await api.getNote(noteId);
    const targetFormat = getNoteFormatConversionTarget(current.contentFormat);
    const targetLabel = targetFormat === "markdown" ? "Markdown" : t("noteTemplatePicker.richText");
    const accepted = await confirm({
      title: t("note.format.convertTitle", { target: targetLabel }),
      description: t("noteList.conversionHint"),
      confirmText: t("note.format.convertConfirm"),
    });
    if (!accepted) return;

    if (state.activeNote?.id === current.id) {
      requestActiveNoteFormatConversion({ noteId: current.id, targetFormat });
      return;
    }

    const converted = convertNoteContent(current.content, current.contentText, targetFormat);
    const updated = await api.updateNoteConfirmed(current.id, {
      ...converted,
      version: current.version,
      ...(targetFormat === "markdown" ? { syncToYjs: true } : {}),
    } as any);
    if (targetFormat === "tiptap-json") {
      try { await api.releaseYjsRoom(current.id); } catch { /* 下次打开时会重新建立房间 */ }
    }
    actions.updateNoteInList({
      id: updated.id,
      contentText: updated.contentText,
      contentFormat: updated.contentFormat,
      updatedAt: updated.updatedAt,
      version: updated.version,
    });
    actions.updateNoteTab({
      id: updated.id,
      contentFormat: updated.contentFormat,
      updatedAt: updated.updatedAt,
    });
    actions.refreshNotes();
    emitKnowledgeTreeRefresh("note-format-converted-from-note-list");
    toast.success(t("noteList.converted", { target: targetLabel }));
  };

  const handleMenuAction = async (actionId: string) => {
    const targetId = menu.targetId;
    closeMenu();
    if (!targetId) return;

    const targetNote = state.notes.find((n) => n.id === targetId);
    if (!targetNote) return;

    if (actionId.startsWith("color_mark_")) {
      const raw = actionId.slice("color_mark_".length);
      const nextColor = raw === "none" ? null : (isNoteColorMark(raw) ? raw : null);
      haptic.light();
      const updated = await api.updateNote(targetId, { colorMark: nextColor });
      actions.updateNoteInList({ id: targetId, colorMark: updated.colorMark ?? nextColor });
      actions.updateNoteTab({ id: targetId, colorMark: updated.colorMark ?? nextColor } as unknown as Partial<import("@/store/AppContext").OpenNoteTab> & { id: string; });
      if (state.activeNote?.id === targetId) {
        actions.setActiveNote({ ...state.activeNote, colorMark: updated.colorMark ?? nextColor });
      }
      emitKnowledgeTreeRefresh("note-color-mark-changed");
      return;
    }

    switch (actionId) {
      case "open": {
        await handleSelectNote(targetId);
        break;
      }
      case "split_right":
      case "split_down": {
        haptic.light();
        actions.splitEditor({
          noteId: targetId,
          direction: actionId === "split_right" ? "right" : "down",
        });
        actions.setMobileView("editor");
        break;
      }
      case "new_note":
      case "new_word":
      case "new_markdown":
      case "new_plaintext":
      case "new_ppt":
      case "new_mindmap":
      case "new_excel":
      case "new_folder": {
        haptic.light();
        const kindMap: Record<string, KnowledgeTreeInlineCreateKind> = {
          new_note: "note",
          new_word: "word",
          new_markdown: "markdown",
          new_plaintext: "plaintext",
          new_ppt: "ppt",
          new_mindmap: "mindmap",
          new_excel: "excel",
          new_folder: "folder",
        };
        try {
          await createFromContextNote(targetId, kindMap[actionId] || "note");
        } catch (error: any) {
          toast.error(error?.message || t("knowledgeTreeUi.createFailed"));
        }
        break;
      }
      case "new_from_template":
      case "new_encrypted": {
        haptic.light();
        try {
          const sourceNode = await loadContextTreeNode(targetId);
          if (actionId === "new_from_template") {
            setContextTemplateParent({ parentId: sourceNode.id });
          } else {
            setContextEncryptedParent({ parentId: sourceNode.id });
          }
        } catch (error: any) {
          toast.error(error?.message || t("knowledgeTreeUi.invalidTarget"));
        }
        break;
      }
      case "share_note": {
        haptic.light();
        setContextShareNote({ id: targetId, title: targetNote.title });
        break;
      }
      case "permissions": {
        haptic.light();
        try {
          setContextPermissionsNode(await loadContextTreeNode(targetId));
        } catch (error: any) {
          toast.error(error?.message || t("noteList.permissionsFailed"));
        }
        break;
      }
      case "convert_format": {
        haptic.light();
        try {
          await convertContextNote(targetId);
        } catch (error: any) {
          toast.error(error?.message || t("noteList.convertFailed"));
        }
        break;
      }
      case "duplicate": {
        haptic.light();
        try {
          const duplicated = await api.duplicateNote(targetId);
          actions.setSelectedNotebook(duplicated.notebookId);
          actions.setSelectedKnowledgeTreeParent(duplicated.treeParentId);
          actions.clearSelectedTags();
          actions.addNoteToList({
            id: duplicated.id,
            userId: duplicated.userId,
            title: duplicated.title,
            contentText: duplicated.contentText || "",
            notebookId: duplicated.notebookId,
            workspaceId: duplicated.workspaceId ?? null,
            isPinned: duplicated.isPinned || 0,
            isFavorite: duplicated.isFavorite || 0,
            isLocked: duplicated.isLocked || 0,
            isArchived: duplicated.isArchived || 0,
            isTrashed: duplicated.isTrashed || 0,
            version: duplicated.version || 1,
            sortOrder: duplicated.sortOrder || 0,
            updatedAt: duplicated.updatedAt,
            createdAt: duplicated.createdAt,
            contentFormat: duplicated.contentFormat,
            noteType: duplicated.noteType,
          } as NoteListItem);
          if (duplicated.noteType === "excel") {
            pushExcelAppPath(duplicated.id);
          } else if (duplicated.noteType === "sheet") {
            pushSheetAppPath(duplicated.id);
          } else {
            actions.setViewMode("notebook");
            actions.setActiveNote(duplicated);
            if (userPrefs.prefs.enableNoteTabs) {
              actions.openNoteTab({
                id: duplicated.id,
                title: duplicated.title,
                notebookId: duplicated.notebookId,
                workspaceId: duplicated.workspaceId,
                contentFormat: duplicated.contentFormat,
                isLocked: duplicated.isLocked,
                isTrashed: duplicated.isTrashed,
                updatedAt: duplicated.updatedAt,
              });
            }
          }
          actions.setMobileView("editor");
          window.requestAnimationFrame(() => revealCreatedKnowledgeTreeNote(duplicated.treeParentId));
          emitKnowledgeTreeRefresh("note-duplicated-from-note-list");
          actions.refreshNotes();
          actions.refreshNotebooks();
          toast.success(t("noteList.copyCreated"));
        } catch (error: any) {
          toast.error(error?.message || t("knowledgeTreeUi.copyFailed"));
        }
        break;
      }
      case "save_as_template": {
        haptic.light();
        const name = await prompt({
          title: t("note.contextMenu.saveAsTemplate"),
          description: t("noteList.templateSnapshot"),
          defaultValue: targetNote.title,
          confirmText: t("common.save"),
          validate: (value) => {
            const length = value.trim().length;
            if (length === 0) return t("noteList.templateNameRequired");
            return length > 200 ? t("noteList.templateNameTooLong") : null;
          },
        });
        if (name == null) break;
        try {
          await noteTemplatesApi.createFromNote(targetId, name.trim());
          toast.success(t("noteList.templateSaved"));
        } catch (error) {
          toast.error((error as { message?: string } | null)?.message || t("noteList.saveTemplateFailed"));
        }
        break;
      }
      case "toggle_pin": {
        haptic.light();
        const newVal = targetNote.isPinned === 1 ? 0 : 1;
        await api.updateNote(targetId, { isPinned: newVal } as any);
        actions.updateNoteInList({ id: targetId, isPinned: newVal });
        if (state.activeNote?.id === targetId) {
          actions.setActiveNote({ ...state.activeNote, isPinned: newVal });
        }
        break;
      }
      case "toggle_fav": {
        haptic.light();
        const newVal = targetNote.isFavorite === 1 ? 0 : 1;
        await api.updateNote(targetId, { isFavorite: newVal } as any);
        actions.updateNoteInList({ id: targetId, isFavorite: newVal });
        break;
      }
      case "toggle_lock": {
        haptic.medium();
        const newVal = targetNote.isLocked === 1 ? 0 : 1;
        await api.updateNote(targetId, { isLocked: newVal } as any);
        actions.updateNoteInList({ id: targetId, isLocked: newVal });
        if (state.activeNote?.id === targetId) {
          actions.setActiveNote({ ...state.activeNote, isLocked: newVal });
        }
        break;
      }
      case "export_md":
      case "export_md_zip": {
        // 单笔记导出：锁定态允许（只读操作，不涉及修改）。
        // 显式 ZIP 入口即使没有附件也保持 .zip；原 Markdown 行为继续兼容自动打包。
        haptic.light();
        const toastId = toast.info(t('export.exportingNote', { name: targetNote.title }), 0);
        try {
          const ok = await exportSingleNote(targetId, {
            forceZip: actionId === "export_md_zip",
          });
          toast.dismiss(toastId);
          if (ok === "canceled") break;
          if (ok) {
            toast.success(t('export.exportComplete'));
          } else {
            toast.error(t('export.exportFailed', { error: '' }));
          }
        } catch (err: any) {
          toast.dismiss(toastId);
          toast.error(err?.message || t('export.exportFailed', { error: String(err) }));
        }
        break;
      }
      case "export_pdf": {
        // 单笔记导出 PDF：
        //   - Electron 桌面端：直接保存矢量 PDF（走主进程 printToPDF）；
        //   - 浏览器：html2canvas + jsPDF 直接生成并下载 PDF（光栅，中文正常）。
        haptic.light();
        const toastId = toast.info(t('export.exportingNote', { name: targetNote.title }), 0);
        try {
          const res = await exportSingleNoteAsPDF(targetId);
          toast.dismiss(toastId);
          if (res.ok) {
            toast.success(t('export.exportComplete'));
          } else if (!res.ok && res.mode === "canceled") {
            // 用户主动取消保存对话框，不提示错误
          } else {
            toast.error(t('export.exportFailed', { error: (res as { error?: string }).error || '' }));
          }
        } catch (err: any) {
          toast.dismiss(toastId);
          toast.error(err?.message || t('export.exportFailed', { error: String(err) }));
        }
        break;
      }
      case "export_png":
      case "export_jpg": {
        // 单笔记导出 PNG / JPG：复用编辑器/侧边栏已有的 html2canvas 链路。
        haptic.light();
        const format = actionId === "export_png" ? "png" : "jpg";
        const toastId = toast.info(t('note.exportImageExporting') || '导出中...', 0);
        try {
          const fresh = await api.getNote(targetId);
          await exportNoteAsImage(
            {
              id: fresh.id,
              title: fresh.title,
              content: fresh.content,
              contentText: fresh.contentText,
              contentFormat: fresh.contentFormat,
              updatedAt: fresh.updatedAt,
            },
            { format }
          );
          toast.dismiss(toastId);
        } catch (err: any) {
          toast.dismiss(toastId);
          toast.error(err?.message || t('note.exportImageFailed') || '导出失败');
        }
        break;
      }
      case "export_word": {
        // 单笔记导出 .docx：
        //   - 复用 wordNoteService 已有的 exportNoteAsDocx + downloadDocxBlob（TiptapEditor 工具栏同款）
        //   - 走 dynamic import 避免把 office IR / docx 生成模块计入首屏 bundle
        //   - 老笔记 content 可能是 HTML / Markdown / 纯文本，exportNoteAsDocx 内部已做兜底
        haptic.light();
        const toastId = toast.info(t('export.exportingNote', { name: targetNote.title }), 0);
        try {
          // 右键菜单只持有 noteId，需要先拉一次完整笔记拿到 content
          const fresh = await api.getNote(targetId);
          const { exportNoteAsDocx, downloadDocxBlob } = await import("@/lib/wordNoteService");
          const blob = await exportNoteAsDocx(fresh.content || "", fresh.title || "未命名笔记", undefined, fresh.id);
          await downloadDocxBlob(blob, fresh.title || "未命名笔记");
          toast.dismiss(toastId);
          toast.success(t('export.exportComplete'));
        } catch (err: any) {
          toast.dismiss(toastId);
          toast.error(err?.message || t('export.exportFailed', { error: String(err) }));
        }
        break;
      }
      case "export_ppt": {
        haptic.light();
        const toastId = toast.info(t('export.exportingNote', { name: targetNote.title }), 0);
        try {
          const { exportPptNote } = await import("@/lib/pptNoteService");
          const saved = await exportPptNote(targetId);
          toast.dismiss(toastId);
          if (saved !== "canceled") toast.success(t('export.exportComplete'));
        } catch (err) {
          toast.dismiss(toastId);
          toast.error(err instanceof Error && err.message ? err.message : t('export.exportFailed', { error: String(err) }));
        }
        break;
      }
      case "export_html": {
        // 单笔记导出独立 .html：图片内联、脚本剥除；用户在系统保存面板取消时不提示。
        haptic.light();
        const toastId = toast.info(t('export.exportingNote', { name: targetNote.title }), 0);
        try {
          const saved = await exportSingleNoteAsHtml(targetId);
          toast.dismiss(toastId);
          if (saved) toast.success(t('export.exportComplete'));
        } catch (err) {
          toast.dismiss(toastId);
          toast.error(err instanceof Error && err.message ? err.message : t('export.exportFailed', { error: String(err) }));
        }
        break;
      }
      case "trash": {
        haptic.heavy();
        // 若右键目标在多选中且多选 >1，批量移入回收站
        if (selectedIds.has(targetId) && selectedIds.size > 1) {
          const ids = Array.from(selectedIds);
          // 过滤掉已锁定的笔记（不允许操作）
          const movable = ids.filter((id) => {
            const n = state.notes.find((x) => x.id === id);
            return n && !n.isLocked;
          });
          if (movable.length === 0) {
            toast.warning(t('common.noteLockedCannotEdit') || t('editor.lockedBanner'));
            break;
          }
          if (state.activeNote && movable.includes(state.activeNote.id)) actions.setActiveNote(null);
          for (const id of movable) {
            actions.removeNoteFromList(id);
            actions.removeNoteTab(id);
          }
          setSelectedIds(new Set());
          setLastClickedId(null);
          Promise.all(movable.map((id) => api.updateNote(id, { isTrashed: 1 } as any)))
            .then(() => {
              actions.refreshNotebooks();
              actions.refreshNotes();
              // TAG-CLEANUP-ON-NOTE-DELETE-01: 批量软删除后刷新标签列表
              api.getTags().then(actions.setTags).catch(() => {});
              toast.success(t('noteList.bulkTrashSuccess', { count: movable.length }));
            })
            .catch((err) => {
              console.error(err);
              actions.refreshNotes();
            });
          break;
        }
        if (state.activeNote?.id === targetId) actions.setActiveNote(null);
        actions.removeNoteFromList(targetId);
        actions.removeNoteTab(targetId);
        api.updateNote(targetId, { isTrashed: 1 } as any)
          .then(() => {
            actions.refreshNotebooks();
            actions.refreshNotes();
            // TAG-PRUNE-UNUSED-ON-NOTE-DELETE-01: 软删除后刷新标签列表并清理失效筛选
            api.getTags().then((tags) => {
              actions.setTags(tags);
              // 清理 selectedTagIds 中已消失的标签
              const validTagIds = new Set(tags.map((t: any) => t.id));
              const currentSelected = state.selectedTagIds;
              const invalidIds = currentSelected.filter(id => !validTagIds.has(id));
              if (invalidIds.length > 0) {
                const remaining = currentSelected.filter(id => validTagIds.has(id));
                if (remaining.length > 0) {
                  actions.setSelectedTags(remaining);
                } else {
                  actions.clearSelectedTags();
                  // RV2: 只在当前是标签视图时才回退，不破坏笔记本/搜索等上下文
                  if (state.viewMode === "tag") {
                    if (state.selectedNotebookId) {
                      actions.setViewMode("notebook");
                    } else {
                      actions.setViewMode("all");
                    }
                  }
                }
              }
            }).catch(() => {});
          })
          .catch(console.error);
        break;
      }
      case "move": {
        // 多选批量移动
        if (selectedIds.has(targetId) && selectedIds.size > 1) {
          const ids = Array.from(selectedIds).filter((id) => {
            const n = state.notes.find((x) => x.id === id);
            return n && !n.isLocked;
          });
          if (ids.length === 0) {
            toast.warning(t('common.noteLockedCannotEdit') || t('editor.lockedBanner'));
            break;
          }
          // 批量移动要求源都在同一个 workspace，否则直接拒绝（后端反正也会拒）。
          // 用 Set 收集所有涉及到的 workspaceId（归一化 undefined/"" → null）。
          const wsSet = new Set<string | null>(
            ids.map((id) => {
              const n = state.notes.find((x) => x.id === id);
              return (n?.workspaceId || null) as string | null;
            }),
          );
          if (wsSet.size > 1) {
            toast.warning(t("noteList.moveSeparately"));
            break;
          }
          const [sourceWs] = Array.from(wsSet);
          setMoveModal({
            noteIds: ids,
            noteTitle: targetNote.title,
            notebookId: targetNote.notebookId,
            sourceWorkspaceId: sourceWs ?? null,
          });
        } else {
          setMoveModal({
            noteIds: [targetId],
            noteTitle: targetNote.title,
            notebookId: targetNote.notebookId,
            sourceWorkspaceId: (targetNote.workspaceId || null) as string | null,
          });
        }
        break;
      }

    }
  };

  const handleMoveNote = async (targetNotebookId: string) => {
    if (!moveModal) return;
    const ids = moveModal.noteIds;
    const results = await Promise.allSettled(
      ids.map((id) => api.updateNote(id, { notebookId: targetNotebookId } as any))
    );
    const failed = results.filter((r) => r.status === "rejected").length;
    const success = ids.length - failed;
    if (success > 0) {
      rememberLastMoveNotebook(moveModal.sourceWorkspaceId, targetNotebookId);
    }

    // 识别"跨工作区被后端拒绝"的专属错误码，给出显式提示——否则会落到
    // bulkMoveFailed 的通用"移动失败"文案，让用户不知道问题是什么。
    // 后端返回形如 { error, code: "CROSS_WORKSPACE_MOVE_FORBIDDEN", ... }，
    // api.ts 的 request() 会把该 body 序列化后塞进 Error.message。
    const crossWsRejected = results.filter(
      (r) =>
        r.status === "rejected" &&
        /CROSS_WORKSPACE_MOVE_FORBIDDEN/.test(String((r as PromiseRejectedResult).reason?.message || "")),
    ).length;

    // 批量移动允许部分成功，失败的笔记仍留在原目录。
    const activeIndex = state.activeNote ? ids.indexOf(state.activeNote.id) : -1;
    if (state.activeNote && results[activeIndex]?.status === "fulfilled") {
      actions.setActiveNote({ ...state.activeNote, notebookId: targetNotebookId });
    }

    setMoveModal(null);
    setSelectedIds(new Set());
    setLastClickedId(null);
    await fetchNotes();
    actions.refreshNotebooks();

    if (ids.length === 1) {
      if (failed) {
        if (crossWsRejected > 0) {
          toast.error(t("noteList.crossWorkspaceMove"));
        } else {
          toast.error(t('noteList.bulkMoveFailed', { error: '' }));
        }
      }
    } else if (failed === 0) {
      toast.success(t('noteList.bulkMoveSuccess', { count: success }));
    } else if (success === 0) {
      if (crossWsRejected === failed) {
        toast.error(t("noteList.crossWorkspaceMove"));
      } else {
        toast.error(t('noteList.bulkMoveFailed', { error: '' }));
      }
    } else {
      toast.warning(t('noteList.bulkMovePartial', { success, failed }));
    }
  };

  return {
    setMoveModal,
    handleMenuAction,
    contextTemplateParent,
    setContextTemplateParent,
    contextEncryptedParent,
    setContextEncryptedParent,
    contextPermissionsNode,
    setContextPermissionsNode,
    moveModal,
    handleMoveNote,
  };
}
