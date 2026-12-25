import type { Note } from "@/types";
import { createBlockPatchOperationId, type BlockPatchResult } from "@/lib/blockPatchApi";
import { rememberPageBody } from "@/lib/noteBody";
import { saveNoteInOrder } from "@/lib/noteSaves";
import { rememberSavedNote } from "@/lib/noteSyncSafety";
import { hasUnsentText } from "@/lib/offlineQueue";
import { getOfflineNoteSnapshot } from "@/lib/offlineRead";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { shouldRetryTiptapBlockPatch } from "@/lib/tiptapBlockPatchRuntime";

/** 把算好的几块改动送给服务器。 */
export type SendBlockPatch = (
  noteId: string,
  request: { expectedNoteVersion: number; operationId: string },
) => Promise<BlockPatchResult>;

/**
 * 正文只送改动的几块，和这篇笔记的其他保存排同一个队；没送成就由队列改送整篇。
 * `base` 是这次修改的底稿，`send` 里的改动从它算起。
 */
export function saveNoteBlocks(
  base: Note,
  { title, content, contentText }: { title: string; content: string; contentText?: string },
  send: SendBlockPatch,
): Promise<Note> {
  const { contentFormat } = base;
  const cacheScope = getOfflineQueueStorageKey();
  const payload = { title, content, contentText, contentFormat, writeSource: "live-autosave" };
  return saveNoteInOrder(base.id, base.version, payload, async (version) => {
    // 更早的正文还没送到，或打开的是本机副本、还没和服务器核对过：服务器那边未必是这份底稿，只送几块会把差的部分留在外面。
    if (hasUnsentText(base.id) || getOfflineNoteSnapshot(base.id)) throw new Error("The server may not have the text these blocks belong to");
    rememberPageBody(base.id, { title, content, contentFormat, version });
    const request = { expectedNoteVersion: version, operationId: createBlockPatchOperationId() };
    const result = await send(base.id, request).catch((error: unknown) => {
      if (!shouldRetryTiptapBlockPatch(error)) throw error;
      // 可能已经写进去了，只是没收到回音：用同一个编号再问，服务器不会写第二遍。
      return send(base.id, request);
    });
    const saved: Note = {
      ...base,
      title: result.title || title,
      content: result.content,
      contentText: result.contentText,
      contentFormat: (result.contentFormat || contentFormat) as Note["contentFormat"],
      notebookId: result.notebookId ?? base.notebookId,
      version: result.version,
      updatedAt: result.updatedAt,
    };
    rememberSavedNote(saved);
    void import("@/lib/syncEngine").then((module) => module.cacheNoteContent(saved, cacheScope)).catch(() => {});
    return saved;
  });
}
