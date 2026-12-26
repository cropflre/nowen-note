import { api } from "@/lib/api";
import {
  buildRootDocumentFollowupPatch,
  resolveRootDocumentNodeType,
  resolveRootDocumentTitle,
  type RootDocumentCreateInput,
} from "@/lib/rootDocumentCreatePolicy";
import type { Note } from "@/types";

/** 在根目录（不属于任何笔记本）新建笔记，并补上知识树接口不接受的内容和格式。 */
export async function createRootDocument(input: RootDocumentCreateInput): Promise<Note> {
  const { knowledgeTreeApi } = await import("@/lib/knowledgeTreeApi");
  const createdNode = await knowledgeTreeApi.create({
    parentId: null,
    nodeType: resolveRootDocumentNodeType(input),
    title: resolveRootDocumentTitle(input),
  });

  const note = await api.getNote(createdNode.resourceId);
  const followupPatch = buildRootDocumentFollowupPatch(note, input);
  if (!followupPatch) return note;
  return await api.updateNote(createdNode.resourceId, {
    ...followupPatch,
    version: note.version || 1,
  } as Partial<Note>);
}

/**
 * 界面上没有可用的笔记本时新建笔记。列表可能只是还没读到，所以先问一次；
 * 确实一个都没有就建在根目录，不要求用户先去建笔记本。
 */
export async function createNoteWithoutNotebook(input: Omit<RootDocumentCreateInput, "notebookId">): Promise<Note> {
  const [first] = await api.getNotebooks();
  return first
    ? api.createNote({ ...input, notebookId: first.id } as Partial<Note>)
    : createRootDocument(input);
}
