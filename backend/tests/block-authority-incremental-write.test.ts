import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

// 保存时只改写有变化的块。这里核对：一次次增量保存后留下的记录，
// 必须与把同一篇正文从头写一遍完全相同；数据库里已损坏的记录，保存或修复后必须恢复。

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-block-incremental-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");
process.env.ELECTRON_USER_DATA = tmpDir;

let db: ReturnType<typeof import("../src/db/schema").getDb>;
let closeDb: typeof import("../src/db/schema").closeDb;
let store: typeof import("../src/lib/blockAuthorityStore");
let syncNoteBlocks: typeof import("../src/lib/noteBlocks").syncNoteBlocks;
let synchronizeRecoveredBlockAuthority: typeof import("../src/services/blockAuthorityRecovery").synchronizeRecoveredBlockAuthority;

test.before(async () => {
  const schema = await import("../src/db/schema");
  closeDb = schema.closeDb;
  db = schema.getDb();
  store = await import("../src/lib/blockAuthorityStore");
  ({ syncNoteBlocks } = await import("../src/lib/noteBlocks"));
  ({ synchronizeRecoveredBlockAuthority } = await import("../src/services/blockAuthorityRecovery"));
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES ('writer', 'writer', 'hash')").run();
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES ('folder', 'writer', 'Folder')").run();
});

test.after(() => {
  closeDb?.();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

type Format = "tiptap-json" | "markdown";

function createNote(content: string, format: Format): string {
  const id = randomUUID();
  db.prepare(`
    INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, version)
    VALUES (?, 'writer', 'folder', 'Note', ?, '', ?, 1)
  `).run(id, content, format);
  return id;
}

function save(noteId: string, content: string, format: Format, noteVersion: number): string {
  db.prepare("UPDATE notes SET content = ?, version = ? WHERE id = ?").run(content, noteVersion, noteId);
  const synced = syncNoteBlocks(db, noteId, content, format);
  // 保存接口直接递上刚算好的块，其他入口从库里重读，两种都要覆盖。
  const indexedBlocks = noteVersion % 2 ? synced.blocks : undefined;
  store.rebuildBlockAuthorityStore(db, noteId, synced.content, format, { noteVersion, operationType: "whole-save", indexedBlocks });
  return synced.content;
}

/** 与编号、版本号和时间无关的全部块数据；编号换成它在正文里的次序。 */
function stored(noteId: string) {
  const index = db.prepare("SELECT * FROM note_blocks_index WHERE noteId = ? ORDER BY blockOrder").all(noteId) as any[];
  const records = db.prepare("SELECT * FROM note_block_records WHERE noteId = ? ORDER BY blockOrder").all(noteId) as any[];
  const refs = db.prepare("SELECT blockId, attachmentId FROM note_block_attachment_refs WHERE noteId = ?").all(noteId) as any[];
  const names = new Map<string, string>(records.map((row) => [row.blockId, `record-${row.blockOrder}`]));
  const name = (id: string | null) => id && (names.get(id) ?? id);
  const plain = ({ noteId: _note, createdAt: _created, updatedAt: _updated, version: _version, ...row }: any) => ({
    ...row,
    blockId: name(row.blockId),
    parentBlockId: name(row.parentBlockId),
  });
  return {
    index: index.map(plain),
    records: records.map(plain),
    refs: refs.map((row) => `${name(row.blockId)} ${row.attachmentId}`).sort(),
  };
}

function assertSameAsFreshWrite(noteId: string, content: string, format: Format, message: string) {
  const fresh = createNote(content, format);
  assert.equal(save(fresh, content, format, 1), content, `${message}: the saved text is already final`);
  assert.deepEqual(stored(noteId), stored(fresh), message);
  assert.deepEqual(store.readAuthoritativeNoteContent(db, noteId, content), { content, source: "blocks", status: "healthy" }, message);
}

/** 固定种子，失败时可以原样重跑。 */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

const image = (id: number) => ({ type: "image", attrs: { src: `/api/attachments/attachment-${id}`, alt: null, title: null } });
const paragraph = (text: string, extra?: unknown) => ({ type: "paragraph", content: [{ type: "text", text }, ...(extra ? [extra] : [])] });

function randomTiptapBlock(next: () => number, step: number): unknown {
  const text = next() < 0.3 ? "重复的段落" : `第 ${step} 步 ${Math.floor(next() * 1000)}`;
  const kind = Math.floor(next() * 5);
  if (kind === 0) return { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text }] };
  if (kind === 1) return { type: "blockquote", content: [paragraph(text), paragraph("引用第二段")] };
  if (kind === 2) return { type: "bulletList", content: [text, "第二项"].map((item) => ({ type: "listItem", content: [paragraph(item)] })) };
  if (kind === 3) return paragraph(text, image(Math.floor(next() * 4)));
  return paragraph(text);
}

function editTiptap(content: string, next: () => number, step: number): string {
  const doc = JSON.parse(content);
  const at = Math.floor(next() * doc.content.length);
  const action = Math.floor(next() * 5);
  if (action === 0 && doc.content.length > 2) doc.content.splice(at, 1);
  else if (action === 1) doc.content.splice(at, 0, randomTiptapBlock(next, step));
  else if (action === 2) doc.content.push(...doc.content.splice(at, 1));
  else if (action === 3) doc.content[at] = { ...paragraph(`改成第 ${step} 步`, next() < 0.5 ? image(step % 4) : undefined), attrs: doc.content[at].attrs };
  else doc.content.reverse();
  return JSON.stringify(doc);
}

function editMarkdown(content: string, next: () => number, step: number): string {
  const parts = content.split("\n\n");
  const at = Math.floor(next() * parts.length);
  const action = Math.floor(next() * 4);
  const fresh = [`段落 ${step}`, `## 标题 ${step}`, "- 一\n- 二", "重复的段落", `![图](/api/attachments/attachment-${step % 4})`][Math.floor(next() * 5)];
  if (action === 0 && parts.length > 2) parts.splice(at, 1);
  else if (action === 1) parts.splice(at, 0, fresh);
  else if (action === 2) parts.push(...parts.splice(at, 1));
  else parts[at] = fresh;
  return parts.join("\n\n");
}

const starts: Record<Format, string> = {
  "tiptap-json": JSON.stringify({ type: "doc", content: [paragraph("开头"), paragraph("中间", image(1)), paragraph("结尾")] }),
  markdown: "# 标题\n\n第一段\n\n- 列表\n\n![图](/api/attachments/attachment-1)\n\n结尾",
};

const formats = ["tiptap-json", "markdown"] as const;

test("DCC-002 saving step by step leaves the same block records as writing the note at once", () => {
  for (const format of formats) {
    for (const seed of [7, 20261226, 424242]) {
      const next = random(seed);
      const noteId = createNote(starts[format], format);
      let content = save(noteId, starts[format], format, 1);
      let versions = new Map<string, { payload: string; version: number }>();
      for (let step = 1; step <= 40; step += 1) {
        const message = `${format}, seed ${seed}, step ${step}`;
        content = save(noteId, (format === "markdown" ? editMarkdown : editTiptap)(content, next, step), format, step + 1);
        assertSameAsFreshWrite(noteId, content, format, message);
        const rows = db.prepare("SELECT blockId, payload, version FROM note_block_records WHERE noteId = ?").all(noteId) as any[];
        for (const row of rows) {
          const before = versions.get(row.blockId);
          if (before) assert.equal(row.version, before.version + (before.payload === row.payload ? 0 : 1), `${message}: version of a block`);
        }
        versions = new Map(rows.map((row) => [row.blockId, row]));
      }
    }
  }
});

const damages: Array<[name: string, sql: string]> = [
  ["the stored text of a block", "UPDATE note_block_records SET payload = payload || 'x' WHERE noteId = ? AND blockOrder = 0"],
  ["the searchable text of a block", "UPDATE note_block_records SET plainText = 'x' WHERE noteId = ? AND blockOrder = 0"],
  ["the place of a block", "UPDATE note_block_records SET path = '9' WHERE noteId = ? AND blockOrder = 0"],
  ["a missing block", "DELETE FROM note_block_records WHERE noteId = ? AND blockOrder = 0"],
  ["missing attachment references", "DELETE FROM note_block_attachment_refs WHERE noteId = ?"],
  ["the block index", "UPDATE note_blocks_index SET plainText = 'x', path = '9' WHERE noteId = ? AND blockOrder = 0"],
];

test("DCC-008 an ordinary save and the recovery run both repair damaged block records", () => {
  for (const format of formats) {
    for (const [name, sql] of damages) {
      for (const repair of ["save", "recovery"] as const) {
        const noteId = createNote(starts[format], format);
        let content = save(noteId, starts[format], format, 1);
        assert.ok(db.prepare(sql).run(noteId).changes > 0);
        if (repair === "save") {
          content = save(noteId, content.replace("结尾", "结尾改过"), format, 2);
        } else {
          assert.deepEqual(synchronizeRecoveredBlockAuthority(db, [noteId]), { synchronized: 1, skipped: [], failures: [] });
        }
        assertSameAsFreshWrite(noteId, content, format, `${format}, ${name}, ${repair}`);
      }
    }
  }
});
