import "./setup-db-isolation";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { closeDb, getDb } from "../src/db/schema";
import { ENCRYPTED_NOTE_FORMAT } from "../src/lib/encryptedNotes";
import attachments, { handleDownloadAttachment } from "../src/routes/attachments";
import { sharedRouter } from "../src/routes/shares";
import { ensureNotebookPublicationTables } from "../src/runtime/notebook-publication";

// 锁定的含义是「只读、防误改」，不是「不公开」。单篇分享里锁定笔记可以正常打开，
// 目录分享必须一致，否则访客看到的目录会缺篇，而发布者没有任何提示。
const app = new Hono();
app.get("/api/attachments/:id", handleDownloadAttachment);
app.route("/api/attachments", attachments);
app.route("/api/shared", sharedRouter);

const db = getDb();
const publicPath = "/api/shared/notebook-public/directory-token";
const imageId = randomUUID();
const imageBytes = "locked note image";
const { envelope } = JSON.parse(fs.readFileSync(
  new URL("../../frontend/src/lib/encryptedNotes/__tests__/fixtures/envelope-v1.json", import.meta.url), "utf8",
));

function insertNote(
  id: string,
  notebookId: string,
  options: { locked?: boolean; trashed?: boolean; encrypted?: boolean; content?: string } = {},
) {
  db.prepare(`
    INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, isLocked, isTrashed)
    VALUES (?, 'owner', ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, notebookId, id,
    options.encrypted ? JSON.stringify(envelope) : options.content || "{}",
    options.encrypted ? "" : id,
    options.encrypted ? ENCRYPTED_NOTE_FORMAT : "tiptap-json",
    options.locked ? 1 : 0, options.trashed ? 1 : 0,
  );
}

function insertImage(id: string, noteId: string) {
  const directory = path.join(process.env.ELECTRON_USER_DATA!, "attachments");
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, `${id}.png`), imageBytes);
  db.prepare(`
    INSERT INTO attachments (id, noteId, userId, filename, path, mimeType, size)
    VALUES (?, ?, 'owner', 'photo.png', ?, 'image/png', ?)
  `).run(id, noteId, `${id}.png`, imageBytes.length);
}

const imageContent = (id: string) =>
  JSON.stringify({ type: "doc", content: [{ type: "image", attrs: { src: `/api/attachments/${id}` } }] });

async function getJson(url: string): Promise<any> {
  const response = await app.request(url);
  assert.equal(response.status, 200, `${url} -> ${response.status}`);
  return response.json();
}

test.before(() => {
  process.env.ATTACHMENT_SIGNING_SECRET = "synthetic-test-attachment-secret";
  ensureNotebookPublicationTables();
  db.exec(`
    INSERT INTO users (id, username, passwordHash) VALUES ('owner', 'owner', 'x');
    INSERT INTO notebooks (id, userId, name) VALUES ('root', 'owner', '汇川'), ('elsewhere', 'owner', '未发布目录');
    INSERT INTO notebooks (id, userId, parentId, name) VALUES ('child', 'owner', 'root', '子目录');
    INSERT INTO notebook_publications (id, notebookId, ownerId, token, accessMode, permission, allowComment)
      VALUES ('publication', 'root', 'owner', 'directory-token', 'public', 'comment', 1);
  `);
  insertNote("open-note", "root");
  insertNote("locked-note", "root", { locked: true, content: imageContent(imageId) });
  insertNote("locked-child-note", "child", { locked: true });
  insertNote("trashed-locked-note", "root", { locked: true, trashed: true });
  insertNote("unpublished-locked-note", "elsewhere", { locked: true });
  insertImage(imageId, "locked-note");
});

test.after(() => closeDb());

test("公开目录列出锁定笔记，包括子目录里的，但不列出回收站和未发布目录的笔记", async () => {
  const tree = await getJson(`${publicPath}/tree`);
  const expected = ["locked-child-note", "locked-note", "open-note"];
  assert.deepEqual(tree.notes.map((note: { id: string }) => note.id).sort(), expected);
  assert.deepEqual(
    tree.resources.filter((item: { resourceType: string }) => item.resourceType === "note")
      .map((item: { resourceId: string }) => item.resourceId).sort(),
    expected,
  );
  const [entry] = await getJson("/api/shared/notebook-public/index");
  assert.equal(entry.noteCount, expected.length, "公共空间显示的篇数要和目录里实际能看到的一致");
});

test("访客能打开锁定笔记、加载其中的图片并评论，正文保持只读", async () => {
  for (const url of [`${publicPath}/resources/note:locked-note`, `${publicPath}/notes/locked-note`]) {
    const note = await getJson(url);
    assert.match(note.content, new RegExp(`/api/attachments/${imageId}\\?`));
    const image = await app.request(note.attachmentUrls[imageId]);
    assert.equal(image.status, 200);
    assert.equal(await image.text(), imageBytes);
  }

  const comment = await app.request(`${publicPath}/notes/locked-note/comments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nickname: "访客", content: "看到了" }),
  });
  assert.equal(comment.status, 201);
  assert.equal((await getJson(`${publicPath}/notes/locked-note/comments`)).length, 1);
  assert.equal(
    (db.prepare("SELECT isLocked FROM notes WHERE id = 'locked-note'").get() as { isLocked: number }).isLocked,
    1,
  );
});

test("移入回收站、移出发布目录或撤销发布后，锁定笔记和已签发的图片地址立即失效", async () => {
  const { attachmentUrls } = await getJson(`${publicPath}/notes/locked-note`);
  const denied = async (reason: string) => {
    assert.equal((await app.request(attachmentUrls[imageId])).status, 403, `${reason}：图片`);
    assert.notEqual((await app.request(`${publicPath}/notes/locked-note`)).status, 200, `${reason}：正文`);
    assert.notEqual((await app.request(`${publicPath}/resources/note:locked-note`)).status, 200, `${reason}：资源`);
  };

  db.exec("UPDATE notes SET isTrashed = 1 WHERE id = 'locked-note'");
  await denied("移入回收站");
  db.exec("UPDATE notes SET isTrashed = 0, notebookId = 'elsewhere' WHERE id = 'locked-note'");
  await denied("移出发布目录");
  db.exec("UPDATE notes SET notebookId = 'root' WHERE id = 'locked-note'");
  assert.equal((await app.request(attachmentUrls[imageId])).status, 200);
  db.exec("UPDATE notebook_publications SET isActive = 0");
  await denied("撤销发布");

  assert.equal((await app.request(`${publicPath}/notes/unpublished-locked-note`)).status, 410);
  db.exec("UPDATE notebook_publications SET isActive = 1");
  assert.equal((await app.request(`${publicPath}/notes/unpublished-locked-note`)).status, 404);
  assert.equal((await app.request(`${publicPath}/notes/trashed-locked-note`)).status, 404);
});

// 锁定笔记可以公开，不等于受保护的内容也能公开：带密码的子目录在应用里要先解锁才能看，
// 加密笔记也不允许单篇分享。公开目录必须同样拦住，无论里面的笔记有没有锁定。
test("带密码的子目录和加密笔记不进公开目录，取消密码后恢复", async () => {
  const mixedPath = "/api/shared/notebook-public/mixed-token";
  const vaultImageId = randomUUID();
  db.exec(`
    INSERT INTO notebooks (id, userId, name) VALUES ('mixed', 'owner', '对外资料');
    INSERT INTO notebooks (id, userId, parentId, name) VALUES ('vault', 'owner', 'mixed', 'vault');
    INSERT INTO notebooks (id, userId, parentId, name) VALUES ('vault-inner', 'owner', 'vault', 'vault-inner');
    INSERT INTO notebook_publications (id, notebookId, ownerId, token, accessMode, permission, allowComment)
      VALUES ('mixed-publication', 'mixed', 'owner', 'mixed-token', 'public', 'comment', 1);
    INSERT INTO mindmaps (id, userId, title, data)
      VALUES ('vault-map', 'owner', 'vault-map', '{"root":{"id":"root","text":"vault-map-text","children":[]}}');
    UPDATE knowledge_tree_nodes SET parentId = 'notebook:vault' WHERE id = 'mindmap:vault-map';
  `);
  insertNote("mixed-note", "mixed");
  insertNote("vault-note", "vault");
  insertNote("vault-locked-note", "vault", { locked: true, content: imageContent(vaultImageId) });
  insertNote("vault-inner-note", "vault-inner", { locked: true });
  insertImage(vaultImageId, "vault-locked-note");
  insertNote("cipher-note", "mixed", { encrypted: true });
  insertNote("cipher-locked-note", "mixed", { encrypted: true, locked: true });
  // 加密笔记下面的普通子笔记不受影响，仍归在所在目录下。
  insertNote("mixed-child-note", "mixed");
  db.exec("UPDATE knowledge_tree_nodes SET parentId = 'note:cipher-note' WHERE id = 'note:mixed-child-note'");

  const vaultNotes = ["vault-inner-note", "vault-locked-note", "vault-note"];
  const visible = async () => {
    const tree = await getJson(`${mixedPath}/tree`);
    const entry = (await getJson("/api/shared/notebook-public/index"))
      .find((item: { token: string }) => item.token === "mixed-token");
    const ids = tree.notes.map((note: { id: string }) => note.id).sort();
    assert.equal(entry.noteCount, ids.length, "公共空间显示的篇数要和目录里实际能看到的一致");
    assert.deepEqual(
      tree.resources.filter((item: { resourceType: string }) => item.resourceType === "note")
        .map((item: { resourceId: string }) => item.resourceId).sort(),
      ids,
    );
    return { tree, ids };
  };
  const statuses = async (noteId: string) => Promise.all([
    app.request(`${mixedPath}/notes/${noteId}`),
    app.request(`${mixedPath}/resources/note:${noteId}`),
    app.request(`${mixedPath}/notes/${noteId}/comments`),
    app.request(`${mixedPath}/notes/${noteId}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nickname: "访客", content: "不该成功" }),
    }),
  ]).then((responses) => responses.map((response) => response.status));

  assert.deepEqual((await visible()).ids, ["mixed-child-note", "mixed-note", ...vaultNotes]);
  const signedImage = (await getJson(`${mixedPath}/notes/vault-locked-note`)).attachmentUrls[vaultImageId];
  assert.equal((await app.request(signedImage)).status, 200);

  db.exec("INSERT INTO notebook_passwords (notebookId, passwordHash) VALUES ('vault', 'x')");
  const { tree, ids } = await visible();
  assert.deepEqual(ids, ["mixed-child-note", "mixed-note"]);
  assert.deepEqual(tree.notebooks.map((notebook: { id: string }) => notebook.id), ["mixed"]);
  assert.doesNotMatch(JSON.stringify(tree), /vault|cipher-locked-note|ciphertext/);
  assert.equal(
    tree.resources.find((item: { resourceId: string }) => item.resourceId === "mixed-child-note").notebookId,
    "mixed",
  );
  for (const noteId of [...vaultNotes, "cipher-note", "cipher-locked-note"]) {
    assert.deepEqual(await statuses(noteId), [404, 404, 404, 404], noteId);
  }
  assert.equal((await app.request(`${mixedPath}/resources/mindmap:vault-map`)).status, 404);
  assert.equal((await app.request(signedImage)).status, 403, "设置密码前签发的图片地址也要失效");

  // 直接发布的目录自己带密码，是发布者明确公开的，不受影响。
  db.exec("UPDATE notebook_passwords SET notebookId = 'mixed'");
  assert.deepEqual((await visible()).ids, ["mixed-child-note", "mixed-note", ...vaultNotes]);
  assert.equal((await app.request(signedImage)).status, 200);
  assert.deepEqual(await statuses("cipher-note"), [404, 404, 404, 404]);
});
