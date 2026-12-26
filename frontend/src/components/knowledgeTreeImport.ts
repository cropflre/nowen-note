import i18n from "i18next";
import { prompt as appPrompt } from "@/components/ui/confirm";
import { api, getCurrentWorkspace } from "@/lib/api";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { hideLockedFolderDescendants, isFolderUnlocked, loadUnlockedFolderIds } from "@/lib/knowledgeTreePassword";
import {
  formatMarkdownImportFailures,
  importHtmlFileIntoKnowledgeTree,
  importHtmlFilesIntoKnowledgeTree,
  importMarkdownFilesIntoKnowledgeTree,
  importMarkdownZipFilesIntoKnowledgeTree,
  markdownBatchImportedCount,
  pickHtmlFiles,
  pickMarkdownFiles,
  pickMarkdownZipFiles,
} from "@/lib/knowledgeTreeMarkdownDrop";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { wechatArticleLinks } from "@/lib/wechatCapture";
import { toast } from "@/lib/toast";

type LoadedNote = Awaited<ReturnType<typeof api.getNote>>;

export type KnowledgeTreeImportKind =
  | "markdown"
  | "markdown-zip"
  | "word"
  | "ppt"
  | "sheet"
  | "wechat"
  | "html";

interface KnowledgeTreeImportOptions {
  parent: KnowledgeTreeNode | null;
  nodes: KnowledgeTreeNode[];
  fallbackNotebookId: string | null;
}

async function resolvePhysicalNotebookId({
  parent,
  nodes,
  fallbackNotebookId,
}: KnowledgeTreeImportOptions): Promise<string> {
  if (parent) {
    let cursor: KnowledgeTreeNode | undefined = parent;
    const byId = new Map(nodes.map((candidate) => [candidate.id, candidate]));
    const visited = new Set<string>();
    while (cursor && !visited.has(cursor.id)) {
      visited.add(cursor.id);
      if (cursor.resourceType === "notebook") return cursor.resourceId;
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
    if (parent.resourceType === "note") {
      return (await api.getNote(parent.resourceId)).notebookId;
    }
  }
  // 导入到根目录要先借一个目录落脚再移出来；没解锁的密码目录移不出来，不能借。
  const unlockedIds = loadUnlockedFolderIds();
  const open = new Set(hideLockedFolderDescendants(nodes, unlockedIds).filter((node) => isFolderUnlocked(node, unlockedIds)));
  const locked = new Set(nodes.filter((node) => !open.has(node)).map((node) => node.resourceId));
  if (fallbackNotebookId && !locked.has(fallbackNotebookId)) return fallbackNotebookId;
  const notebook = (await api.getNotebooks()).find((candidate) => !locked.has(candidate.id));
  if (notebook) return notebook.id;
  throw new Error(i18n.t("quickImport.noFolder"));
}

async function moveImportedNote(
  noteId: string,
  notebookId: string,
  parent: KnowledgeTreeNode | null,
): Promise<void> {
  const targetParentId = parent?.id ?? null;
  if (targetParentId !== `notebook:${notebookId}`) {
    await knowledgeTreeApi.move(`note:${noteId}`, { parentId: targetParentId });
  }
}

export async function importWordIntoKnowledgeTree(
  options: KnowledgeTreeImportOptions,
): Promise<LoadedNote | null> {
  const notebookId = await resolvePhysicalNotebookId(options);
  const { pickDocxFile, importDocxAsNote } = await import("@/lib/wordNoteService");
  const file = await pickDocxFile();
  if (!file) return null;
  const toastId = toast.info(i18n.t("quickImport.progressWord"), 0);
  try {
    const { note } = await importDocxAsNote({ notebookId, file });
    await moveImportedNote(note.id, notebookId, options.parent);
    toast.dismiss(toastId);
    toast.success(i18n.t("quickImport.done"));
    return note as LoadedNote;
  } catch (error) {
    toast.dismiss(toastId);
    throw error;
  }
}

export async function importPptIntoKnowledgeTree(
  options: KnowledgeTreeImportOptions,
): Promise<LoadedNote | null> {
  const { pickPptxFile, importPptxAsNote } = await import("@/lib/pptNoteService");
  const file = await pickPptxFile();
  if (!file) return null;
  const toastId = toast.info(i18n.t("quickImport.progressPpt"), 0);
  try {
    const { note } = await importPptxAsNote({ parentId: options.parent?.id ?? null, file });
    toast.dismiss(toastId);
    toast.success(i18n.t("quickImport.done"));
    return note as LoadedNote;
  } catch (error) {
    toast.dismiss(toastId);
    throw error;
  }
}

export async function importSheetIntoKnowledgeTree(
  options: KnowledgeTreeImportOptions,
): Promise<KnowledgeTreeNode | null> {
  const { pickSheetFile, importSheetFileAsNode } = await import("@/lib/sheetNoteService");
  const file = await pickSheetFile();
  if (!file) return null;
  const toastId = toast.info(i18n.t("quickImport.progressSheet"), 0);
  try {
    const node = await importSheetFileAsNode({
      parentId: options.parent?.id ?? null,
      file,
    });
    toast.dismiss(toastId);
    toast.success(i18n.t("quickImport.done"));
    return node;
  } catch (error) {
    toast.dismiss(toastId);
    throw error;
  }
}

export async function importMarkdownIntoKnowledgeTree(
  options: KnowledgeTreeImportOptions,
): Promise<LoadedNote | null> {
  const files = await pickMarkdownFiles();
  if (files.length === 0) return null;

  const toastId = toast.info(i18n.t("quickImport.progressMarkdown", { count: files.length }), 0);
  let result: Awaited<ReturnType<typeof importMarkdownFilesIntoKnowledgeTree>>;
  try {
    result = await importMarkdownFilesIntoKnowledgeTree(files, options.parent?.id ?? null);
  } finally {
    toast.dismiss(toastId);
  }

  if (result.imported.length === 0) {
    throw new Error(
      result.failures.length > 0
        ? formatMarkdownImportFailures(result.failures)
        : i18n.t("quickImport.failedMarkdown"),
    );
  }
  if (result.failures.length > 0) {
    toast.warning(
      i18n.t("htmlNoteFormat.import.partial", {
        imported: result.imported.length,
        failed: result.failures.length,
        details: formatMarkdownImportFailures(result.failures),
      }),
      8000,
    );
  } else {
    toast.success(i18n.t("quickImport.doneMarkdown", { count: result.imported.length }));
  }
  return result.imported[0];
}

/** 导入 .html/.htm 文件为纯展示的 HTML 笔记（contentFormat: "html"），默认以预览打开。 */
export async function importHtmlIntoKnowledgeTree(
  options: KnowledgeTreeImportOptions,
): Promise<LoadedNote | null> {
  const files = await pickHtmlFiles();
  if (files.length === 0) return null;

  const toastId = toast.info(i18n.t("htmlNoteFormat.import.progress", { count: files.length }), 0);
  let result: Awaited<ReturnType<typeof importHtmlFilesIntoKnowledgeTree>>;
  try {
    result = await importHtmlFilesIntoKnowledgeTree(files, options.parent?.id ?? null);
  } finally {
    toast.dismiss(toastId);
  }

  if (result.imported.length === 0) {
    throw new Error(
      result.failures.length > 0
        ? formatMarkdownImportFailures(result.failures)
        : i18n.t("htmlNoteFormat.import.failed"),
    );
  }
  if (result.failures.length > 0) {
    toast.warning(
      i18n.t("htmlNoteFormat.import.partial", {
        imported: result.imported.length,
        failed: result.failures.length,
        details: formatMarkdownImportFailures(result.failures),
      }),
      8000,
    );
  } else {
    toast.success(i18n.t("htmlNoteFormat.import.success", { count: result.imported.length }));
  }
  return result.imported[0];
}

export async function importMarkdownZipIntoKnowledgeTree(
  options: KnowledgeTreeImportOptions,
): Promise<LoadedNote | null> {
  const files = await pickMarkdownZipFiles();
  if (files.length === 0) return null;

  const toastId = toast.info(i18n.t("quickImport.progressZip", { count: files.length }), 0);
  let result: Awaited<ReturnType<typeof importMarkdownZipFilesIntoKnowledgeTree>>;
  try {
    result = await importMarkdownZipFilesIntoKnowledgeTree(files, {
      parentId: options.parent?.id ?? null,
      targetNotebookId: options.parent?.resourceType === "notebook"
        ? options.parent.resourceId
        : undefined,
      workspaceId: options.parent
        ? options.parent.workspaceId || "personal"
        : getCurrentWorkspace(),
      targetLabel: options.parent?.title || i18n.t("quickImport.currentRoot"),
    });
  } finally {
    toast.dismiss(toastId);
  }

  if (result.cancelled) return null;
  const importedCount = markdownBatchImportedCount(result);
  if (importedCount === 0) {
    throw new Error(
      result.failures.length > 0
        ? formatMarkdownImportFailures(result.failures)
        : i18n.t("quickImport.failedZip"),
    );
  }
  if (result.failures.length > 0) {
    toast.warning(
      i18n.t("quickImport.partialNotes", {
        count: importedCount,
        failed: result.failures.length,
        details: formatMarkdownImportFailures(result.failures),
      }),
      8000,
    );
  } else {
    toast.success(i18n.t("quickImport.doneZip", { count: importedCount }));
  }
  return result.imported[0];
}

export async function importWeChatArticleIntoKnowledgeTree(
  options: KnowledgeTreeImportOptions,
): Promise<LoadedNote | null> {
  const parentId = options.parent?.id ?? null;
  const scope = getOfflineQueueStorageKey();
  const workspace = getCurrentWorkspace();
  const checkScope = () => {
    if (isMobileLocalMode()) throw new Error(i18n.t("quickImport.articleNeedsServer"));
    if (scope !== getOfflineQueueStorageKey() || workspace !== getCurrentWorkspace()) {
      throw new Error(i18n.t("quickImport.articleScopeChanged"));
    }
  };
  checkScope();
  const raw = await appPrompt({
    title: i18n.t("quickImport.articleTitle"),
    description: i18n.t("quickImport.articleDescription"),
    placeholder: "https://mp.weixin.qq.com/s/...",
    confirmText: i18n.t("quickImport.item"),
    validate: (value) => wechatArticleLinks(value).length === 1 ? null : i18n.t("quickImport.articleInvalid"),
  });
  if (raw == null) return null;
  checkScope();
  const [url] = wechatArticleLinks(raw);
  const toastId = toast.info(i18n.t("quickImport.articleProgress"), 0);
  let reason: string;
  try {
    const result = await api.urlImport(url, undefined, parentId);
    checkScope();
    // 旧版服务端忽略 parentId，仍需从默认笔记本移动到指定位置。
    if (result.parentId === undefined) await moveImportedNote(result.noteId, result.notebookId, options.parent);
    const note = await api.getNote(result.noteId);
    checkScope();
    if (result.images.failed) toast.warning(i18n.t("quickImport.articleImagesMissing", { count: result.images.failed }));
    else toast.success(i18n.t("urlImport.importSuccess", { title: result.title }));
    return note;
  } catch (error) {
    if (!(error instanceof Error) || (error as { code?: string }).code !== "WECHAT_ARTICLE_UNAVAILABLE") throw error;
    reason = error.message;
    checkScope();
  } finally {
    toast.dismiss(toastId);
  }

  const body = await appPrompt({
    title: reason,
    description: i18n.t("quickImport.articlePasteHelp"),
    multiline: true,
    placeholder: i18n.t("quickImport.articlePastePlaceholder"),
    confirmText: i18n.t("quickImport.articlePasteConfirm"),
  });
  if (!body?.trim()) return null;
  checkScope();
  const lines = body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const doc = document.implementation.createHTMLDocument(Array.from(lines[0]).slice(0, 80).join(""));
  const link = doc.createElement("a");
  link.href = url;
  link.textContent = i18n.t("quickImport.articleOriginal");
  doc.body.append(link);
  for (const line of lines) {
    const paragraph = doc.createElement("p");
    paragraph.textContent = line;
    doc.body.append(paragraph);
  }
  const file = new File([doc.documentElement.outerHTML], "微信文章.html", { type: "text/html" });
  const note = await importHtmlFileIntoKnowledgeTree(file, parentId);
  checkScope();
  toast.success(i18n.t("urlImport.importSuccess", { title: note.title }));
  return note;
}
