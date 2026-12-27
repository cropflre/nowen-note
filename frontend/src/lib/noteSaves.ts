import type { Note } from "@/types";
import { markDraftAcknowledged } from "@/lib/draftStorage";
import { LatestOnlyVersionedSaveQueue } from "@/lib/latestOnlyVersionedSaveQueue";
import { keepEarliestTitleBase } from "@/lib/noteTitleBase";

export type NoteUpdateMutation = Partial<Note> & Record<string, unknown>;

export function mergeDefinedNoteUpdates(
  previous: NoteUpdateMutation,
  next: NoteUpdateMutation,
): NoteUpdateMutation {
  const merged: NoteUpdateMutation = { ...previous };
  for (const [key, value] of Object.entries(next)) {
    if (key !== "version" && value !== undefined) merged[key] = value;
  }
  return keepEarliestTitleBase(previous, merged);
}

/** The change is safe on this device, but the server has not confirmed it. */
export function isUnconfirmedSave(note: Note): boolean {
  const { __offlineQueued, __syncPending } = note as Note & { __offlineQueued?: boolean; __syncPending?: boolean };
  return __offlineQueued === true || __syncPending === true;
}

type WholeNoteSender = (noteId: string, payload: NoteUpdateMutation, version: number) => Promise<Note>;

let queue: LatestOnlyVersionedSaveQueue<NoteUpdateMutation, Note> | null = null;

/** 本页的笔记保存排一个队：同一篇一次只送一份，后一份接着前一份推进到的版本。 */
export function startNoteSaves(sendWhole: WholeNoteSender): void {
  queue = new LatestOnlyVersionedSaveQueue(sendWhole, mergeDefinedNoteUpdates);
}

export function stopNoteSaves(): void {
  queue = null;
}

/**
 * 排队保存标题和正文。`send` 是只送改动部分的写法（块级保存），内容要和 `payload` 一致；
 * 和别的保存并到一起，或者这样没送成时，改送整篇。
 */
export async function saveNoteInOrder(
  noteId: string,
  baseVersion: number,
  payload: NoteUpdateMutation,
  send?: (version: number) => Promise<Note>,
): Promise<Note> {
  if (!queue) {
    if (!send) throw new Error("Note saves are not installed");
    return send(baseVersion);
  }
  const { result } = await queue.enqueue({ key: noteId, baseVersion, payload, send });

  // A pending conflict is locally durable but is not a server acknowledgement of this body.
  // Never let the editor clear the only recoverable draft for that state.
  if (!isUnconfirmedSave(result)) {
    // EditorPane and other callers historically clear drafts by noteId after their Promise
    // resolves. All coalesced callers receive this same latest result, so record the exact
    // authoritative body first. draftStorage will refuse a late caller's cleanup if a newer
    // local snapshot has already replaced it.
    markDraftAcknowledged({
      noteId,
      title: result.title,
      content: result.content,
      contentText: result.contentText,
      serverVersion: result.version,
    });
  }
  return result;
}

/** 已经交出去、还没得到回音的内容，以及它接着的版本。 */
export const getUnconfirmedSave = (noteId: string) => queue?.getUnconfirmed(noteId) ?? null;

export const isNoteSaving = (noteId: string) => getUnconfirmedSave(noteId) !== null;

/** 让开着这篇的编辑器先交出最后几个字。给了改动时只管移入回收站和锁定：以后不再接受正文。 */
export function handOverLastWords(noteId: string, change?: Partial<Note>): void {
  if (change && change.isTrashed !== 1 && change.isLocked !== 1) return;
  window.dispatchEvent(new CustomEvent("nowen:before-note-switch", { detail: { noteId } }));
}

/** 切库前等待所有在途保存，期间有写入失败则取消重启。 */
export const allNoteSavesSettled = async () => { await queue?.whenAllIdle(); };

/** 等已经交出去的保存都有了结果，成没成都算。 */
export const noteSavesSettled = async (noteId: string) => { await queue?.whenIdle(noteId); };
