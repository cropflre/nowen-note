import type { Note } from "@/types";
import { api } from "../api";
import { hasWrittenBody } from "../noteBody";
import {
  discardResolvedQueueItems, enqueue, getQueue, getOfflineQueueStorageKey, isBuiltOn, isOwnEdit, type OfflineQueueItem,
} from "../offlineQueue";
import { getServerNote } from "../serverNote";
import { isEncryptedNoteFormat, readEncryptedNoteEnvelope, validateEncryptedNoteWrite } from "./noteDocument";

/**
 * 版本号往前走了，服务器上却仍是这次修改所基于的那份密文时，返回服务器的版本号：
 * 排队的那次保存已经送到，或者别处只是置顶、移动，接着保存不会盖掉别人写的。
 */
async function versionToContinueOn(note: Note, pending: OfflineQueueItem | undefined): Promise<number | null> {
  try {
    const server = await getServerNote(note.id);
    const same = hasWrittenBody(server, { title: pending?.body?.title, content: note.content, contentFormat: note.contentFormat })
      || (!!pending && isBuiltOn(pending, server));
    return same && server.version > note.version ? server.version : null;
  } catch {
    return null;
  }
}

export async function saveEncryptedNoteCiphertext(note: Note, content: string, signal: AbortSignal): Promise<Note & { __offlineQueued?: boolean }> {
  readEncryptedNoteEnvelope(note);
  const contentFormat = note.contentFormat;
  validateEncryptedNoteWrite({ content, contentFormat, contentText: "" }, note as unknown as Record<string, unknown>);
  const scope = getOfflineQueueStorageKey();
  const entries = getQueue().filter((item) => item.noteId === note.id && item.type === "updateNote" && isEncryptedNoteFormat(item.body?.contentFormat) && isOwnEdit(item));
  if (entries.some((item) => item.body?.contentFormat !== contentFormat)) throw new Error("Resolve encrypted protocol conflict first");
  if (entries.some((item) => item.conflict || item.errorCode === "VERSION_CONFLICT")) throw new Error("Resolve encrypted conflict first");
  const pending = entries.at(-1);
  const payload = { content, contentFormat, contentText: "", version: note.version };
  // 断网时改过的标题还排着，跟这次保存一起送；不带上它，存好之后清掉排队的那条就会丢。
  const title = pending?.body?.title === undefined ? {} : { title: String(pending.body.title) };
  try {
    // Bypass ordinary plaintext draft snapshots and automatic conflict rebasing.
    let baseVersion = note.version;
    const response = await api.updateNoteConfirmed(note.id, { ...title, ...payload }).catch(async (error) => {
      const version = (error as { status?: number })?.status === 409 ? await versionToContinueOn(note, pending) : null;
      if (version === null || scope !== getOfflineQueueStorageKey()) throw error;
      baseVersion = version;
      return api.updateNoteConfirmed(note.id, { ...title, ...payload, version });
    });
    if (response.id !== note.id || response.content !== content || response.contentFormat !== contentFormat
      || response.contentText !== "" || !Number.isSafeInteger(response.version) || response.version !== baseVersion + 1) throw new Error("Ciphertext acknowledgement mismatch");
    if ((!signal.aborted || signal.reason === "auto-lock") && scope === getOfflineQueueStorageKey() && pending) {
      discardResolvedQueueItems(pending);
      if (getQueue().some((item) => item.id === pending.id && item.body?.content === pending.body?.content)) throw new Error("Acknowledged ciphertext queue not cleared");
    }
    return response;
  } catch (error) {
    if (signal.aborted || scope !== getOfflineQueueStorageKey()) throw error;
    const status = (error as { status?: number })?.status;
    if (status !== undefined || (!(error instanceof TypeError) && navigator.onLine !== false)) throw error;
    const pending = { ...note, ...payload, updatedAt: new Date().toISOString() };
    enqueue({
      type: "updateNote", noteId: note.id, url: `/notes/${encodeURIComponent(note.id)}`, method: "PUT",
      body: payload, note: { ...pending, content: undefined, contentText: undefined },
    }, { sent: true });
    // Existing queue persistence may fail under quota/privacy mode; read-back is required.
    if (!getQueue().some((item) => item.noteId === note.id && item.type === "updateNote" && item.body?.content === content && item.body?.contentFormat === contentFormat)) throw new Error("Ciphertext queue not persisted");
    return { ...pending, __offlineQueued: true };
  }
}
