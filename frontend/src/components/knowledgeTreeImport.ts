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
  throw new Error("请先新建或解锁一个目录，再导入内容");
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
  const toastId = toast.info("正在导入 Word 文档…", 0);
  try {
    const { note } = await importDocxAsNote({ notebookId, file });
    await moveImportedNote(note.id, notebookId, options.parent);
    toast.dismiss(toastId);
    toast.success("导入成功");
    return note as LoadedNote;
  } catch (error) {
    toast.dismiss(toastId);
    throw error;
  }
}

export async function importPptIntoKnowledgeTree(
  options: KnowledgeTreeImportOptions,
): Promise<LoadedNote | null> {
  const notebookId = await resolvePhysicalNotebookId(options);
  const { pickPptxFile, importPptxAsNote } = await import("@/lib/pptNoteService");
  const file = await pickPptxFile();
  if (!file) return null;
  const toastId = toast.info("正在导入 PPTX 演示文稿…", 0);
  try {
    const { note } = await importPptxAsNote({ notebookId, file });
    await moveImportedNote(note.id, notebookId, options.parent);
    toast.dismiss(toastId);
    toast.success("导入成功");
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
  const toastId = toast.info("正在导入表格…", 0);
  try {
    const node = await importSheetFileAsNode({
      parentId: options.parent?.id ?? null,
      file,
    });
    toast.dismiss(toastId);
    toast.success("导入成功");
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

  const toastId = toast.info(`正在导入 ${files.length} 个 Markdown 文件…`, 0);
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
        : "Markdown 文件导入失败",
    );
  }
  if (result.failures.length > 0) {
    toast.warning(
      `成功导入 ${result.imported.length} 个文件，${result.failures.length} 个失败：${formatMarkdownImportFailures(result.failures)}`,
      8000,
    );
  } else {
    toast.success(`已导入 ${result.imported.length} 个 Markdown 文件`);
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

  const toastId = toast.info(`正在导入 ${files.length} 个 Markdown 附件 ZIP…`, 0);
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
      targetLabel: options.parent?.title || "当前空间根目录",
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
        : "Markdown 附件 ZIP 导入失败",
    );
  }
  if (result.failures.length > 0) {
    toast.warning(
      `成功导入 ${importedCount} 篇笔记，${result.failures.length} 个失败：${formatMarkdownImportFailures(result.failures)}`,
      8000,
    );
  } else {
    toast.success(`已从 ZIP 导入 ${importedCount} 篇笔记`);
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
    if (isMobileLocalMode()) throw new Error("链接导入需要连接服务器，请先切换到账号空间");
    if (scope !== getOfflineQueueStorageKey() || workspace !== getCurrentWorkspace()) {
      throw new Error("账号或工作区已切换，请在目标目录重新导入");
    }
  };
  checkScope();
  const raw = await appPrompt({
    title: "导入公众号文章",
    description: "请输入微信公众号文章链接",
    placeholder: "https://mp.weixin.qq.com/s/...",
    confirmText: "导入",
    validate: (value) => wechatArticleLinks(value).length === 1 ? null : "请粘贴一篇微信公众号文章的完整链接",
  });
  if (raw == null) return null;
  checkScope();
  const [url] = wechatArticleLinks(raw);
  const toastId = toast.info("正在导入文章…", 0);
  let reason: string;
  try {
    const result = await api.urlImport(url, undefined, parentId);
    checkScope();
    // 旧版服务端忽略 parentId，仍需从默认笔记本移动到指定位置。
    if (result.parentId === undefined) await moveImportedNote(result.noteId, result.notebookId, options.parent);
    const note = await api.getNote(result.noteId);
    checkScope();
    if (result.images.failed) toast.warning(`已导入正文，${result.images.failed} 张图片未能下载`);
    else toast.success(`已导入：${result.title}`);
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
    description: "请在微信中打开原文，复制正文后粘贴到这里。将保留文字、段落和原文链接，图片和排版不会导入。",
    multiline: true,
    placeholder: "粘贴文章正文",
    confirmText: "保存到当前位置",
  });
  if (!body?.trim()) return null;
  checkScope();
  const lines = body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const doc = document.implementation.createHTMLDocument(Array.from(lines[0]).slice(0, 80).join(""));
  const link = doc.createElement("a");
  link.href = url;
  link.textContent = "查看微信原文";
  doc.body.append(link);
  for (const line of lines) {
    const paragraph = doc.createElement("p");
    paragraph.textContent = line;
    doc.body.append(paragraph);
  }
  const file = new File([doc.documentElement.outerHTML], "微信文章.html", { type: "text/html" });
  const note = await importHtmlFileIntoKnowledgeTree(file, parentId);
  checkScope();
  toast.success(`已导入：${note.title}`);
  return note;
}
