import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import * as Y from "yjs";

// 网页打开 Markdown 笔记后，正文同时存在 notes 和协同房间里。块级保存、访客编辑、恢复版本等入口
// 只写 notes 的话，网页会继续显示旧正文，接着写还会把刚保存的内容盖掉。
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-room-follows-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.ELECTRON_USER_DATA = directory;
process.env.JWT_SECRET = "collab-room-follows-writes-secret-2026-12";

const OWNER = "room-owner";
const NOTE = "room-note";

let db: any;
let closeDb: () => void;
let app: Hono;
let yjs: typeof import("../src/services/yjs.js");
let parseBlocks: typeof import("../src/lib/markdownBlockPatch.js").parseMarkdownPatchDocument;
let applyMutation: typeof import("../src/sync/apply.js").applyMutation;
let announce: typeof import("../src/services/syncPushWebAnnounce.js").announceSyncPushedNotes;
let withEncryptedBlockWrite: typeof import("../src/lib/encryptedBlockWrites.js").withEncryptedBlockWrite;

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  await import("../src/runtime/block-patch.js");
  const schema = await import("../src/db/schema.js");
  db = schema.getDb();
  closeDb = schema.closeDb;
  yjs = await import("../src/services/yjs.js");
  yjs.onServerYjsUpdate((_noteId, updateBase64) => {
    for (const page of connected) page.receive(updateBase64);
  });
  yjs.onYjsTextSaved((noteId, saved) => savedNotices.push({ noteId, ...saved }));
  ({ parseMarkdownPatchDocument: parseBlocks } = await import("../src/lib/markdownBlockPatch.js"));
  ({ applyMutation } = await import("../src/sync/apply.js"));
  ({ announceSyncPushedNotes: announce } = await import("../src/services/syncPushWebAnnounce.js"));
  ({ withEncryptedBlockWrite } = await import("../src/lib/encryptedBlockWrites.js"));
  const { sharesRouter, sharedRouter } = await import("../src/routes/shares.js");
  app = new Hono();
  app.route("/api/notes", (await import("../src/routes/notes.js")).default);
  app.route("/api/blocks", (await import("../src/routes/blocks.js")).default);
  app.route("/api/shares", sharesRouter);
  app.route("/api/shared", sharedRouter);
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(OWNER, OWNER);
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES ('room-book', ?, '目录')").run(OWNER);
});

test.after(() => {
  closeRooms();
  try { closeDb?.(); } catch { /* 进程即将退出 */ }
  fs.rmSync(directory, { recursive: true, force: true });
});

function closeRooms(): void {
  connected.clear();
  for (const { id } of db?.prepare("SELECT id FROM notes").all() ?? []) yjs.yDestroyDoc(id);
}

const FIRST = "第一段 ^blk_first0000";
const SECOND = "第二段 ^blk_second000";

function reset(content = `${FIRST}\n\n${SECOND}`): void {
  closeRooms();
  savedNotices.length = 0;
  for (const table of ["note_versions", "note_yupdates", "note_ysnapshots", "shares", "notes"]) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  db.prepare(`INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, version)
    VALUES (?, ?, 'room-book', '标题', ?, '', 'markdown', 1)`).run(NOTE, OWNER, content);
}

const connected = new Set<Browser>();
const savedNotices: Array<{ noteId: string; version: number; updatedAt: string }> = [];

/** 一个浏览器：副本存在自己的 IndexedDB 里，关掉页面也不会清掉。 */
class Browser {
  private readonly doc = new Y.Doc();

  /** saved：这个浏览器从前打开时存下的副本。 */
  constructor(saved?: Uint8Array) {
    if (saved) Y.applyUpdate(this.doc, saved);
  }

  get text(): string {
    return this.doc.getText("content").toString();
  }

  /** 连上房间：先收服务器的正文，再把服务器没有的改动补上去。 */
  open(): this {
    const server = new Uint8Array(Buffer.from(yjs.yJoin(NOTE, OWNER).stateBase64, "base64"));
    const known = new Y.Doc();
    Y.applyUpdate(known, server);
    const missing = Y.encodeStateVector(known);
    known.destroy();
    Y.applyUpdate(this.doc, server);
    const update = Y.encodeStateAsUpdate(this.doc, missing);
    connected.add(this);
    if (update.byteLength > 2) this.send(update);
    return this;
  }

  close(): this {
    connected.delete(this);
    return this;
  }

  receive(updateBase64: string): void {
    Y.applyUpdate(this.doc, new Uint8Array(Buffer.from(updateBase64, "base64")));
  }

  /** 默认写在最后一段的末尾。编辑器把块标记藏起来，光标总在它前面。 */
  type(text: string, at = this.text.replace(/ \^blk_\w+$/, "").length): void {
    const before = Y.encodeStateVector(this.doc);
    this.doc.getText("content").insert(at, text);
    this.send(Y.encodeStateAsUpdate(this.doc, before));
  }

  /** 断网时写的字只在这个浏览器里，等下次连上再补。 */
  typeOffline(text: string, at: number): this {
    this.doc.getText("content").insert(at, text);
    return this;
  }

  private send(update: Uint8Array): void {
    const updateBase64 = Buffer.from(update).toString("base64");
    assert.equal(yjs.yApplyUpdate(NOTE, updateBase64, OWNER), "ok");
    for (const page of connected) if (page !== this) page.receive(updateBase64);
  }
}

/** 另一个浏览器现在打开这篇笔记会看到的正文。 */
const roomText = () => new Browser().open().close().text;
const stored = () => db.prepare("SELECT title, content, contentText, version FROM notes WHERE id = ?").get(NOTE) as {
  title: string;
  content: string;
  contentText: string;
  version: number;
};
const keptVersions = () => (db.prepare("SELECT content FROM note_versions WHERE noteId = ?").all(NOTE) as Array<{ content: string }>)
  .map((row) => row.content);

async function request(method: string, url: string, body?: Record<string, unknown>, headers: Record<string, string> = { "X-User-Id": OWNER }) {
  const response = await app.request(url, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() as any };
}

let operation = 0;
/** 没连上协同的页面按块保存：把 blockId 那一段改成 text。 */
async function patchBlock(blockId: string, text: string, version = stored().version) {
  const block = parseBlocks(stored().content).blocks.find((item) => item.blockId === blockId);
  assert.ok(block, `正文里没有 ${blockId}`);
  return request("POST", `/api/blocks/${NOTE}/patch`, {
    expectedNoteVersion: version,
    operationId: `room-follows-${++operation}`,
    operations: [{ type: "replace", blockId, expectedHash: block.contentHash, content: `${text} ^${blockId}` }],
  });
}

test("DCC-002: a Markdown block save also reaches the pages that have the note open", async () => {
  reset();
  const open = new Browser().open();
  assert.equal((await patchBlock("blk_first0000", "第一段，块级保存")).status, 200);
  assert.equal(open.text, stored().content);

  // 已经打开的页面接着写，两边写的都要在。
  open.type("，网页接着写");
  yjs.yFlush(NOTE);
  assert.match(stored().content, /第一段，块级保存/);
  assert.match(stored().content, /，网页接着写/);
});

test("DCC-002: a Markdown block save survives reopening the note from its collaboration history", async () => {
  reset();
  new Browser().open().type("，早先在网页写的");
  yjs.yFlush(NOTE);
  yjs.yDestroyDoc(NOTE);

  assert.equal((await patchBlock("blk_first0000", "第一段，后来保存的")).status, 200);
  yjs.yDestroyDoc(NOTE);

  const reopened = new Browser().open();
  assert.match(reopened.text, /第一段，后来保存的/);
  assert.match(reopened.text, /，早先在网页写的/);
});

test("DCC-004: a Markdown block save keeps what another page is still typing", async () => {
  reset();
  const other = new Browser().open();
  other.type("，另一页刚写的");
  // 另一页的输入还没写回 notes，块级保存就到了。
  const saved = await patchBlock("blk_first0000", "第一段，块级保存", 1);
  if (saved.status === 409) {
    assert.equal((await patchBlock("blk_first0000", "第一段，块级保存")).status, 200);
  } else {
    assert.equal(saved.status, 200);
  }
  yjs.yFlush(NOTE);
  assert.match(stored().content, /，另一页刚写的/);
  assert.match(stored().content, /第一段，块级保存/);
  assert.equal(other.text, stored().content);
});

test("DCC-002: single block writes from tools also reach the open pages", async () => {
  reset();
  const open = new Browser().open();
  const result = await request("PUT", `/api/blocks/${NOTE}/blk_first0000`, {
    text: "工具改过的第一段",
    expectedNoteVersion: 1,
    operationId: "room-follows-single-block",
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.match(open.text, /工具改过的第一段/);
  open.type("，接着写");
  yjs.yFlush(NOTE);
  assert.match(stored().content, /工具改过的第一段/);
  assert.match(stored().content, /，接着写/);
});

test("DCC-002: a visitor's edit of a shared Markdown note reaches the owner's open page", async () => {
  reset();
  const owner = new Browser().open();
  const share = await request("POST", "/api/shares", { noteId: NOTE, permission: "edit" });
  assert.equal(share.status, 201, JSON.stringify(share.body));
  const saved = await request("PUT", `/api/shared/${share.body.shareToken}/content`, {
    content: `访客写的第一段 ^blk_first0000\n\n${SECOND}`,
    contentText: "访客写的第一段 第二段",
    contentFormat: "markdown",
    version: stored().version,
    guestName: "访客",
  }, {});
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.match(owner.text, /访客写的第一段/);
  owner.type("，主人接着写");
  yjs.yFlush(NOTE);
  assert.match(stored().content, /访客写的第一段/);
  assert.match(stored().content, /，主人接着写/);
});

test("DCC-008: restoring an old Markdown version is not doubled by a browser's saved copy", async () => {
  reset();
  const browser = new Browser().open();
  const offline = new Browser().open();
  yjs.yFlush(NOTE);
  db.prepare(`INSERT INTO note_versions (id, noteId, userId, title, content, contentText, contentFormat, version, changeType)
    VALUES ('room-version', ?, ?, '标题', ?, '', 'markdown', 1, 'edit')`).run(NOTE, OWNER, `${FIRST}\n\n${SECOND}`);
  browser.type("，之后写的");
  yjs.yFlush(NOTE);
  offline.close();

  const restored = await request("POST", `/api/shares/note/${NOTE}/versions/room-version/restore`);
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(stored().content, `${FIRST}\n\n${SECOND}`);
  assert.equal(browser.text, stored().content);

  // 另一个浏览器留着恢复之前的副本，再打开时不能把旧内容并回来。
  assert.equal(offline.open().text, stored().content);
  browser.type("，恢复后写的");
  yjs.yFlush(NOTE);
  assert.equal(stored().content, `${FIRST}\n\n第二段，恢复后写的 ^blk_second000`);
});

test("DCC-004: a change written straight to the stored note is merged into the open page, not dropped", () => {
  reset();
  const open = new Browser().open();
  open.type("，先写的");
  yjs.yFlush(NOTE);
  db.prepare("UPDATE notes SET content = replace(content, '第一段', '别处改的第一段'), version = version + 1 WHERE id = ?").run(NOTE);
  open.type("，后写的");
  yjs.yFlush(NOTE);
  assert.match(stored().content, /别处改的第一段/);
  assert.match(stored().content, /，先写的，后写的/);
  assert.equal(open.text, stored().content);
});

test("DCC-004: when both sides changed the same place, the replaced text stays in version history", () => {
  reset("同一段");
  const open = new Browser().open();
  open.type("，网页写的");
  db.prepare("UPDATE notes SET content = '同一段，别处写的', version = version + 1 WHERE id = ?").run(NOTE);
  yjs.yFlush(NOTE);
  assert.match(stored().content, /，网页写的/);
  assert.ok(
    stored().content.includes("，别处写的") || keptVersions().some((content) => content.includes("，别处写的")),
    "别处写的内容既不在正文里，也不在历史版本里",
  );
});

test("DCC-012: a collaboration history older than the stored note does not bring the old text back", () => {
  reset();
  new Browser().open().type("，协同里写的");
  yjs.yFlush(NOTE);
  yjs.yDestroyDoc(NOTE);
  // 旧版本留下的数据：正文后来只写进了 notes，协同历史停在从前。
  db.prepare("UPDATE note_yupdates SET clock = clock - 60000 WHERE noteId = ?").run(NOTE);
  db.prepare("UPDATE note_ysnapshots SET savedHash = NULL WHERE noteId = ?").run(NOTE);
  db.prepare("UPDATE notes SET content = '后来保存的正文', version = version + 1, updatedAt = datetime('now') WHERE id = ?").run(NOTE);
  assert.equal(roomText(), "后来保存的正文");
  assert.ok(keptVersions().some((content) => content.includes("，协同里写的")), "协同里的旧正文要留在历史版本里");
});

test("DCC-012: text that only reached the collaboration history before a crash is still opened", () => {
  reset();
  db.prepare("UPDATE notes SET updatedAt = datetime('now', '-1 hour') WHERE id = ?").run(NOTE);
  new Browser().open().type("，崩溃前写的");
  // 进程在写回 notes 之前退出：只剩更新日志。
  yjs.yDestroyDoc(NOTE);
  assert.doesNotMatch(stored().content, /崩溃前写的/);
  assert.match(roomText(), /，崩溃前写的/);
});

test("DCC-004: another device holding an older body cannot overwrite what the web just wrote", () => {
  reset();
  const web = new Browser().open();
  web.type("，第一句");
  yjs.yFlush(NOTE);
  const phone = stored();
  web.type("，第二句");
  yjs.yFlush(NOTE);
  assert.throws(() => applyMutation(db, {
    userId: OWNER,
    workspaceId: null,
    entityType: "note",
    entityId: NOTE,
    operation: "upsert",
    mutationId: "room-follows-phone",
    deviceId: "phone",
    baseVersion: phone.version,
    payload: {
      id: NOTE, notebookId: "room-book", title: "标题", content: `${phone.content}，手机写的`, contentText: "",
      contentFormat: "markdown", note_type: "normal",
    },
  } as unknown as Parameters<typeof applyMutation>[1]), /VERSION_CONFLICT|服务端版本/);
  assert.match(stored().content, /，第一句，第二句/);
});

test("reading a note gives the open page the same hidden block ids", async () => {
  reset("第一段\n\n第二段");
  const open = new Browser().open();
  open.type("，写了几个字");
  yjs.yFlush(NOTE);
  const read = await request("GET", `/api/notes/${NOTE}`);
  assert.equal(read.status, 200);
  assert.match(stored().content, /\^blk_/);
  assert.equal(open.text, stored().content);
  open.type("，再写", open.text.indexOf("，写了几个字"));
  const ids = stored().content.match(/\^blk_[\w-]+/g);
  yjs.yFlush(NOTE);
  assert.deepEqual(stored().content.match(/\^blk_[\w-]+/g), ids);
});

test("the text kept for search does not contain hidden block ids", () => {
  reset();
  new Browser().open().type("，写了几个字", 3);
  yjs.yFlush(NOTE);
  assert.match(stored().contentText, /第一段，写了几个字/);
  assert.doesNotMatch(stored().contentText, /blk/);
});

test("saving one paragraph of a long note only sends that paragraph to the other pages", async () => {
  const long = Array.from({ length: 400 }, (_, index) => `第 ${index} 段，这里是比较长的正文内容 ^blk_${String(index).padStart(9, "0")}`).join("\n\n");
  reset(long);
  const open = new Browser().open();
  const size = () => (db.prepare("SELECT COALESCE(SUM(LENGTH(update_blob)), 0) AS bytes FROM note_yupdates WHERE noteId = ?").get(NOTE) as { bytes: number }).bytes;
  const before = size();
  assert.equal((await patchBlock("blk_000000200", "第 200 段，改短了")).status, 200);
  assert.equal(open.text, stored().content);
  assert.ok(size() - before < 2000, `一段的修改写了 ${size() - before} 字节`);
});

test("replacing text never splits an emoji", async () => {
  reset("表情😀结尾 ^blk_first0000");
  const open = new Browser().open();
  assert.equal((await patchBlock("blk_first0000", "表情😁结尾")).status, 200);
  assert.equal(open.text, "表情😁结尾 ^blk_first0000");
});

test("DCC-002: a phone's push reaches a page that opened the note before it had any text", () => {
  // 空笔记没有协同历史，房间只在内存里。
  reset("");
  const open = new Browser().open();
  db.prepare("UPDATE notes SET content = '手机写的第一段', version = version + 1, updatedAt = datetime('now') WHERE id = ?").run(NOTE);
  announce(db, OWNER, [{ noteId: NOTE, operation: "upsert" }]);
  assert.equal(open.text, "手机写的第一段");
  open.type("，网页接着写");
  yjs.yFlush(NOTE);
  assert.equal(stored().content, "手机写的第一段，网页接着写");
});

test("DCC-004: a push right after typing keeps what the page has not written back yet", () => {
  reset();
  const open = new Browser().open();
  open.type("，网页刚写的");
  db.prepare("UPDATE notes SET content = replace(content, '第一段', '手机改的第一段'), version = version + 1 WHERE id = ?").run(NOTE);
  announce(db, OWNER, [{ noteId: NOTE, operation: "upsert" }]);
  assert.match(stored().content, /手机改的第一段/);
  assert.match(stored().content, /，网页刚写的/);
  assert.equal(open.text, stored().content);
});

test("DCC-012: text typed right before a crash wins over a later rename", () => {
  reset();
  const page = new Browser().open();
  page.type("，写回过的");
  yjs.yFlush(NOTE);
  page.type("，崩溃前写的");
  yjs.yDestroyDoc(NOTE);
  // 重启之后先改了标题：notes 的时间更新，正文还是写回过的那份。
  db.prepare("UPDATE notes SET title = '新标题', version = version + 1, updatedAt = datetime('now', '+1 hour') WHERE id = ?").run(NOTE);
  assert.match(roomText(), /，写回过的，崩溃前写的/);
  assert.match(stored().content, /，写回过的，崩溃前写的/);
  assert.equal(stored().title, "新标题");
  assert.deepEqual(keptVersions(), []);
});

test("changes saved while nobody has the note open do not pile up in version history", () => {
  reset();
  new Browser().open().type("，网页写的");
  yjs.yFlush(NOTE);
  yjs.yDestroyDoc(NOTE);
  for (const text of ["手机第一次", "手机第二次", "手机第三次"]) {
    db.prepare("UPDATE notes SET content = ?, version = version + 1, updatedAt = datetime('now', '-1 hour') WHERE id = ?").run(`${text} ^blk_first0000`, NOTE);
    announce(db, OWNER, [{ noteId: NOTE, operation: "upsert" }]);
    assert.equal(roomText(), `${text} ^blk_first0000`);
    yjs.yDestroyDoc(NOTE);
  }
  assert.deepEqual(keptVersions(), []);
});

test("DCC-012: data from older versions is settled once, keeping the replaced text", () => {
  reset();
  new Browser().open().type("，协同里写的");
  yjs.yFlush(NOTE);
  yjs.yDestroyDoc(NOTE);
  db.prepare("UPDATE note_yupdates SET clock = clock - 60000 WHERE noteId = ?").run(NOTE);
  db.prepare("UPDATE note_ysnapshots SET savedHash = NULL WHERE noteId = ?").run(NOTE);
  db.prepare("UPDATE notes SET content = '后来保存的正文', version = version + 1, updatedAt = datetime('now') WHERE id = ?").run(NOTE);
  const version = stored().version;
  for (let round = 0; round < 3; round += 1) {
    assert.equal(roomText(), "后来保存的正文");
    yjs.yDestroyDoc(NOTE);
  }
  assert.equal(keptVersions().length, 1);
  assert.equal(stored().version, version, "只是打开笔记，不该产生新版本");
});

test("opening a note only writes when there is something to save", () => {
  reset();
  const before = stored();
  roomText();
  yjs.yFlush(NOTE);
  roomText();
  assert.deepEqual(stored(), before);
});

test("DCC-004: opening a note stored in another format never replaces its body", () => {
  reset();
  const rich = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "富文本正文" }] }] });
  new Browser().open().type("，从前的 Markdown");
  yjs.yFlush(NOTE);
  yjs.yDestroyDoc(NOTE);
  db.prepare("UPDATE notes SET content = ?, contentFormat = 'tiptap-json', version = version + 1 WHERE id = ?").run(rich, NOTE);
  roomText();
  yjs.yFlush(NOTE);
  yjs.yFollowStoredContent(NOTE);
  assert.equal(stored().content, rich);
  assert.deepEqual(keptVersions(), []);
});

test("the text a note had before it was encrypted is not copied into version history", () => {
  reset();
  new Browser().open().type("，加密前的明文");
  yjs.yFlush(NOTE);
  yjs.yDestroyDoc(NOTE);
  db.prepare("UPDATE note_ysnapshots SET savedHash = NULL WHERE noteId = ?").run(NOTE);
  const fixture = JSON.parse(fs.readFileSync(new URL("../../frontend/src/lib/encryptedNotes/__tests__/fixtures/envelope-v1.json", import.meta.url), "utf8"));
  const encrypted = `第一段\n\n\`\`\`nowen-encrypted-v1\n${JSON.stringify({ ...fixture.envelope, kind: "block" })}\n\`\`\``;
  withEncryptedBlockWrite(db, NOTE, encrypted, "markdown", () => db.prepare(
    "UPDATE notes SET content = ?, version = version + 1, updatedAt = datetime('now', '+1 hour') WHERE id = ?",
  ).run(encrypted, NOTE), 1);
  try { new Browser().open(); } catch { /* 拒绝加入也可以 */ }
  yjs.yFlush(NOTE);
  yjs.yFollowStoredContent(NOTE);
  assert.equal(stored().content, encrypted);
  assert.deepEqual(keptVersions(), []);
});

test("a tool's block write lands in the right paragraph when text typed before it has no hidden id yet", async () => {
  reset(`${FIRST}\n\n刚在网页里写的一整段，还没有标记\n\n${SECOND}`);
  const result = await request("PUT", `/api/blocks/${NOTE}/blk_second000`, {
    text: "工具改过的第二段",
    expectedNoteVersion: 1,
    operationId: "room-follows-block-offset",
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(
    stored().content.replace(/ \^blk_[\w-]+/g, "").trim(),
    "第一段\n\n刚在网页里写的一整段，还没有标记\n\n工具改过的第二段",
  );
});

// 编辑器里一次换行算一个字，房间里的 \r\n 算两个：不去掉 \r，换行越靠后，打的字离光标越远。
const WINDOWS = "第一行\r\n\r\n第二行\r\n\r\n第三行";
const after = (text: string, word: string) => text.indexOf(word) + word.length;

test("DCC-004: text typed into a note with Windows line endings is saved where the page shows it", () => {
  reset(WINDOWS);
  const page = new Browser().open();
  assert.equal(page.text, "第一行\n\n第二行\n\n第三行");
  page.type("后面加的字", after(page.text, "第二行"));
  yjs.yFlush(NOTE);
  assert.equal(stored().content, "第一行\n\n第二行后面加的字\n\n第三行");
});

test("opening a note with Windows line endings does not change it", () => {
  reset(WINDOWS);
  new Browser().open().close();
  yjs.yFlush(NOTE);
  assert.deepEqual([stored().content, stored().version, keptVersions()], [WINDOWS, 1, []]);
});

test("DCC-012: Windows line endings kept by an older version are removed without moving text typed offline", () => {
  reset(WINDOWS);
  const old = new Y.Doc();
  old.getText("content").insert(0, WINDOWS);
  const saved = Y.encodeStateAsUpdate(old);
  db.prepare("INSERT INTO note_ysnapshots (noteId, snapshot_blob, updatesMergedTo) VALUES (?, ?, 0)").run(NOTE, Buffer.from(saved));
  const offline = new Browser(saved).typeOffline("断网时写的", after(WINDOWS, "第二行"));
  assert.equal(new Browser().open().text, "第一行\n\n第二行\n\n第三行");
  offline.open();
  yjs.yFlush(NOTE);
  assert.equal(offline.text, "第一行\n\n第二行断网时写的\n\n第三行");
  assert.equal(stored().content, offline.text);
});

test("a tool's save with Windows line endings does not move what the page types next", () => {
  reset("第一行\n\n第二行");
  const page = new Browser().open();
  db.prepare("UPDATE notes SET content = ?, version = version + 1 WHERE id = ?").run(WINDOWS, NOTE);
  yjs.yFollowStoredContent(NOTE);
  assert.equal(page.text, "第一行\n\n第二行\n\n第三行");
  page.type("接着写", after(page.text, "第三行"));
  yjs.yFlush(NOTE);
  assert.equal(stored().content, "第一行\n\n第二行\n\n第三行接着写");
});

test("DCC-001: the pages are told the version their text was stored as", () => {
  reset("正文");
  const page = new Browser().open();
  assert.deepEqual(savedNotices, []);
  page.type("接着写");
  yjs.yFlush(NOTE);
  const { version } = stored();
  const { updatedAt } = db.prepare("SELECT updatedAt FROM notes WHERE id = ?").get(NOTE);
  assert.deepEqual(savedNotices, [{ noteId: NOTE, version, updatedAt }]);
  yjs.yFlush(NOTE);
  assert.equal(savedNotices.length, 1, "没有新内容就不用再通知");
});
