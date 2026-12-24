import type { Note } from "@/types";
import { getQueue, isOwnEdit } from "../offlineQueue";
import { isEncryptedNoteFormat, readEncryptedNoteEnvelope } from "./noteDocument";

/** Reuse the existing scoped queue; never let an older remote cache overwrite pending ciphertext. */
export function pendingEncryptedNote(noteId: string, note?: Note): Note | null {
  const waiting = getQueue().filter((item) => item.noteId === noteId && item.type === "updateNote" && isEncryptedNoteFormat(item.body?.contentFormat));
  const mutation = waiting.filter((item) => isOwnEdit(item)).at(-1) ?? waiting.at(-1);
  if (!mutation) return null;
  const pending = { ...note, ...mutation.note, ...mutation.body, id: noteId, contentText: "" } as Note;
  if (typeof pending.notebookId !== "string" || typeof pending.userId !== "string" || typeof pending.version !== "number") throw new Error("Incomplete encrypted queue entry");
  readEncryptedNoteEnvelope(pending);
  return pending;
}
