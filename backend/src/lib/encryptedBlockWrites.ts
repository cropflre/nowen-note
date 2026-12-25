import type Database from "better-sqlite3";
import { EncryptedNotePayloadError, encryptedBlocksInContent, guardEncryptedNoteMutation } from "./encryptedNotes.js";
import { prepareCached } from "./preparedStatements.js";

/** Only explicit whole-save/Sync writers may change envelopes; derived writers retain every copy. */
export function withEncryptedBlockWrite<T>(
  db: Database.Database, noteId: string, content: string, contentFormat: string,
  write: () => T, encryptedBlocksVersion?: unknown,
): T {
  const read = () => prepareCached(db, "SELECT content, contentFormat FROM notes WHERE id = ?").get(noteId) as
    { content: string; contentFormat: string } | undefined;
  const isPlain = (current: ReturnType<typeof read>) => !/nowen-encrypted/i.test(content) && !/nowen-encrypted/i.test(current?.content || "");
  // 已在外层事务里时，保存点会让全文索引每写一篇就落盘一次；普通笔记没有写入许可要回收，直接写。
  if (db.inTransaction && isPlain(read())) return write();
  return db.transaction(() => {
    const current = read();
    if (isPlain(current)) return write();
    guardEncryptedNoteMutation({ content, contentFormat }, current);
    if (encryptedBlocksVersion !== 1) {
      const signatures = (body: string, format: string) => encryptedBlocksInContent(body, format).map((block) => block.serialized).sort();
      if (JSON.stringify(signatures(current?.content || "", current?.contentFormat || contentFormat)) !== JSON.stringify(signatures(content, contentFormat))) {
        throw new EncryptedNotePayloadError();
      }
    }
    const previous = db.prepare("SELECT content, contentFormat FROM encrypted_block_write_permits WHERE noteId = ?").get(noteId) as
      { content: string; contentFormat: string } | undefined;
    const permit = db.prepare("INSERT OR REPLACE INTO encrypted_block_write_permits (noteId, content, contentFormat) VALUES (?, ?, ?)");
    permit.run(noteId, content, contentFormat);
    try { return write(); }
    finally {
      if (previous) permit.run(noteId, previous.content, previous.contentFormat);
      else db.prepare("DELETE FROM encrypted_block_write_permits WHERE noteId = ?").run(noteId);
    }
  })();
}

export function assertEncryptedBlockCollaborationAllowed(db: Database.Database, noteId: string): void {
  const note = db.prepare("SELECT content, contentFormat FROM notes WHERE id = ?").get(noteId) as
    { content: string; contentFormat: string } | undefined;
  if (note && holdsEncryptedContent(note)) throw new Error("ENCRYPTED_NOTE_COLLABORATION_FORBIDDEN");
}

/** 整篇或局部加密的正文不能进协同房间，也不能由房间写进历史版本。 */
export function holdsEncryptedContent(note: { content: string; contentFormat: string }): boolean {
  return note.contentFormat.startsWith("encrypted-") || /nowen-encrypted/i.test(note.content);
}
