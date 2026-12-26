import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import { KnowledgeTreeCreateDropdown } from "@/components/KnowledgeTreeCreateDropdown";
import NoteTemplatePickerDialog from "@/components/NoteTemplatePickerDialog";
import EncryptedNoteCreateDialog from "@/components/EncryptedNoteCreateDialog";
import {
  importHtmlIntoKnowledgeTree,
  importMarkdownIntoKnowledgeTree,
  importMarkdownZipIntoKnowledgeTree,
  importWordIntoKnowledgeTree,
  importPptIntoKnowledgeTree,
  importSheetIntoKnowledgeTree,
  importWeChatArticleIntoKnowledgeTree,
  type KnowledgeTreeImportKind,
} from "@/components/knowledgeTreeImport";
import { prompt } from "@/components/ui/confirm";
import { api, getCurrentWorkspace } from "@/lib/api";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { defaultInlineCreateTitle, type KnowledgeTreeInlineCreateKind } from "@/lib/knowledgeTreeInlineCreate";
import { isFolderUnlocked, loadUnlockedFolderIds } from "@/lib/knowledgeTreePassword";
import { revealCreatedKnowledgeTreeNote } from "@/lib/knowledgeTreeCreateVisibility";
import { emitKnowledgeTreeRefresh } from "@/lib/workspaceRefreshBridge";
import { isRootDocumentNotebookId } from "@/lib/rootDocumentCreatePolicy";
import { markNewNoteForImmediateEdit } from "@/lib/newNoteImmediateEdit";
import { cancelNewNoteTitleFocus, requestNewNoteTitleFocus } from "@/lib/noteTitleFocus";
import { pushMindMapAppPath } from "@/lib/mindMapDeepLink";
import { pushSheetAppPath } from "@/lib/sheetDeepLink";
import { pushExcelAppPath } from "@/lib/excelDeepLink";
import { noteTemplatesApi } from "@/lib/noteTemplatesApi";
import { pluginApi } from "@/lib/pluginApi";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { toast } from "@/lib/toast";
import { useApp, useAppActions } from "@/store/AppContext";

export type NoteType = "normal" | "markdown" | "plaintext" | "word" | "ppt";

export interface CreateNoteMenuProps {
  open: boolean;
  parentId?: string | null;
  onPick: (type: NoteType) => void | Promise<void>;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement | null>;
}

/** 列表入口复用目录树菜单；侧栏收起时也能创建和导入。 */
export default function CreateNoteMenu({ open, parentId, onPick, onClose, anchorRef }: CreateNoteMenuProps) {
  const { t } = useTranslation();
  const { state } = useApp("selectedNotebookId", "notebooks", "viewMode");
  const actions = useAppActions();
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [templateParent, setTemplateParent] = useState<{ parentId: string | null } | null>(null);
  const [encryptedParent, setEncryptedParent] = useState<{ parentId: string | null } | null>(null);

  useEffect(() => {
    setAnchor(open ? anchorRef.current?.getBoundingClientRect() || null : null);
  }, [open, anchorRef]);

  async function resolveTarget() {
    const [owned, shared] = await Promise.allSettled([knowledgeTreeApi.list(), knowledgeTreeApi.listShared()]);
    if (owned.status === "rejected") throw owned.reason;
    const nodes = [...owned.value.nodes, ...(shared.status === "fulfilled" ? shared.value.nodes : [])];
    const parent = parentId !== undefined
      ? nodes.find((node) => node.id === parentId) || null
      : nodes.find((node) => node.resourceType === "notebook" && node.resourceId === state.selectedNotebookId) || null;
    const expectsParent = parentId !== undefined
      ? parentId !== null
      : !!state.selectedNotebookId && !isRootDocumentNotebookId(state.selectedNotebookId);
    if (expectsParent && !parent) throw new Error(t("knowledgeTreeUi.targetMissing"));
    if (parent && !parent.access.capabilities.canCreate) throw new Error(t("knowledgeTreeUi.cannotCreate"));
    if (parent && !isFolderUnlocked(parent, loadUnlockedFolderIds())) throw new Error(t("knowledgeTreeUi.unlockFirst"));
    return { parent, nodes, fallbackNotebookId: state.selectedNotebookId || state.notebooks[0]?.id || null };
  }

  function refresh(targetParentId: string | null, nodeId?: string) {
    revealCreatedKnowledgeTreeNote(targetParentId, nodeId);
    emitKnowledgeTreeRefresh("content-created-from-note-list");
    actions.refreshNotes();
    actions.refreshNotebooks();
  }

  async function activateNote(note: Awaited<ReturnType<typeof api.getNote>>, newlyCreated = false) {
    if (newlyCreated) {
      if (state.viewMode === "favorites") {
        try { note = await api.updateNote(note.id, { isFavorite: 1 }); } catch { /* 收藏失败不阻断打开。 */ }
      }
      markNewNoteForImmediateEdit(note.id);
    }
    actions.setActiveNote(note);
    actions.addNoteToList(note);
    actions.setMobileView("editor");
  }

  async function create(kind: KnowledgeTreeInlineCreateKind) {
    onClose();
    // 本机模式的文档必须放在文件夹里，由列表选目录或先建默认目录；实际创建成功后再请求标题焦点，取消时不会遗留请求。
    if (isMobileLocalMode() && (kind === "note" || kind === "markdown" || kind === "plaintext" || kind === "word" || kind === "ppt")) {
      await onPick(kind === "note" ? "normal" : kind);
      return;
    }
    const focusRequestId = kind === "note" || kind === "markdown" || kind === "plaintext" || kind === "word" || kind === "ppt" ? requestNewNoteTitleFocus() : null;
    try {
      const target = await resolveTarget();
      let title = defaultInlineCreateTitle(kind);
      if (kind === "folder" || kind === "mindmap" || kind === "sheet" || kind === "excel") {
        const entered = await prompt({ title: t("note.contextMenu.create"), defaultValue: title, confirmText: t("encryptedCreate.create") });
        if (!entered?.trim()) return;
        title = entered.trim();
      }
      const targetParentId = target.parent?.id ?? null;
      const node = await knowledgeTreeApi.create({ parentId: targetParentId, nodeType: kind === "plaintext" ? "note" : kind, ...(kind === "plaintext" ? { contentFormat: "plaintext" as const } : {}), title });
      refresh(targetParentId, node.id);
      if (kind === "folder") toast.success(t("mobileLite.directory.folderCreated"));
      else if (kind === "mindmap") pushMindMapAppPath(node.resourceId);
      else if (kind === "sheet") pushSheetAppPath(node.resourceId);
      else if (kind === "excel") pushExcelAppPath(node.resourceId);
      else await activateNote(await api.getNote(node.resourceId), true);
    } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
      if (focusRequestId !== null) cancelNewNoteTitleFocus(focusRequestId);
      toast.error(error?.message || t("knowledgeTreeUi.createFailed"));
    }
  }

  async function importContent(kind: KnowledgeTreeImportKind) {
    onClose();
    try {
      const target = await resolveTarget();
      if (kind === "sheet") {
        const sheetNode = await importSheetIntoKnowledgeTree(target);
        if (!sheetNode) return;
        refresh(target.parent?.id ?? null, sheetNode.id);
        if (sheetNode.noteType === "excel") pushExcelAppPath(sheetNode.resourceId);
        else pushSheetAppPath(sheetNode.resourceId);
        return;
      }
      const importer = kind === "markdown" ? importMarkdownIntoKnowledgeTree
        : kind === "markdown-zip" ? importMarkdownZipIntoKnowledgeTree
          : kind === "word" ? importWordIntoKnowledgeTree
            : kind === "ppt" ? importPptIntoKnowledgeTree
              : kind === "html" ? importHtmlIntoKnowledgeTree : importWeChatArticleIntoKnowledgeTree;
      const note = await importer(target);
      if (!note) return;
      refresh(target.parent?.id ?? null);
      await activateNote(note);
    } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
      toast.error(error?.message || t("knowledgeTreeUi.importFailed"));
    }
  }

  async function openDialog(kind: "template" | "encrypted") {
    onClose();
    try {
      const target = await resolveTarget();
      const selection = { parentId: target.parent?.id ?? null };
      if (kind === "template") setTemplateParent(selection);
      else setEncryptedParent(selection);
    } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
      toast.error(error?.message || t("knowledgeTreeUi.invalidTarget"));
    }
  }

  async function openTemplateNote(result: { noteId: string; node: KnowledgeTreeNode }) {
    refresh(templateParent!.parentId, result.node.id);
    await activateNote(await api.getNote(result.noteId), true);
  }

  return <>
    <KnowledgeTreeCreateDropdown
      menu={open && anchor ? { parentId: parentId ?? null, anchor } : null}
      onClose={onClose}
      onCreate={(_parentId, kind) => { void create(kind); }}
      onCreateFromTemplate={() => { void openDialog("template"); }}
      onCreateEncrypted={() => { void openDialog("encrypted"); }}
      onImport={(_parentId, kind) => { void importContent(kind); }}
    />
    <NoteTemplatePickerDialog
      open={Boolean(templateParent)} onClose={() => setTemplateParent(null)}
      parentId={templateParent?.parentId ?? null}
      onCreate={async (templateId) => { await openTemplateNote(await noteTemplatesApi.createNote(templateId, templateParent!.parentId)); }}
      onCreatePlugin={async (pluginId, templateId, values) => {
        const result = await pluginApi.createNoteFromTemplate(pluginId, templateId, { workspaceId: getCurrentWorkspace(), parentId: templateParent!.parentId, values });
        await openTemplateNote({ noteId: result.noteId, node: result.node as KnowledgeTreeNode });
      }}
    />
    {encryptedParent && <EncryptedNoteCreateDialog parentId={encryptedParent.parentId} onClose={() => setEncryptedParent(null)} />}
  </>;
}
