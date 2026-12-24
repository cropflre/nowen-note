import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { installNotebookTreeIntegrityGuards } from "../src/runtime/notebook-tree-hardening";
import { transferWorkspaceNotesToOwner } from "../src/services/workspace-deletion";

test("workspace deletion transfers notes and preserves nested notebook hierarchy", () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY);
    CREATE TABLE workspaces (
      id TEXT PRIMARY KEY,
      ownerId TEXT NOT NULL,
      FOREIGN KEY (ownerId) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE workspace_members (
      workspaceId TEXT NOT NULL,
      userId TEXT NOT NULL,
      PRIMARY KEY (workspaceId, userId),
      FOREIGN KEY (workspaceId) REFERENCES workspaces(id) ON DELETE CASCADE,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE notebooks (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      workspaceId TEXT,
      parentId TEXT,
      isDeleted INTEGER NOT NULL DEFAULT 0,
      deletedAt TEXT,
      FOREIGN KEY (parentId) REFERENCES notebooks(id)
    );
    CREATE TABLE notes (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      workspaceId TEXT,
      notebookId TEXT NOT NULL,
      FOREIGN KEY (notebookId) REFERENCES notebooks(id)
    );
    CREATE TABLE tags (id TEXT PRIMARY KEY,userId TEXT NOT NULL,workspaceId TEXT,name TEXT NOT NULL,color TEXT);
    CREATE UNIQUE INDEX unique_personal_tag ON tags(userId,lower(trim(name))) WHERE workspaceId IS NULL;
    CREATE TABLE note_tags (noteId TEXT,tagId TEXT,PRIMARY KEY(noteId,tagId), FOREIGN KEY(noteId) REFERENCES notes(id), FOREIGN KEY(tagId) REFERENCES tags(id));
    CREATE TABLE favorites (userId TEXT,noteId TEXT,workspaceId TEXT,createdAt TEXT,PRIMARY KEY(userId,noteId));
    CREATE TABLE attachments (id TEXT PRIMARY KEY,noteId TEXT,userId TEXT,workspaceId TEXT,path TEXT);
  `);
  installNotebookTreeIntegrityGuards(db);

  try {
    db.exec(`
      INSERT INTO users (id) VALUES ('owner'),('member');
      INSERT INTO workspaces (id, ownerId) VALUES ('workspace', 'owner');
      INSERT INTO workspace_members (workspaceId, userId) VALUES ('workspace', 'owner');
      INSERT INTO notebooks (id, userId, workspaceId, parentId)
      VALUES ('root', 'owner', 'workspace', NULL),
             ('child', 'owner', 'workspace', 'root'),
             ('deep', 'owner', 'workspace', 'child');
      UPDATE notebooks SET isDeleted=1,deletedAt='2026-12-22 13:00:00' WHERE id='child';
      INSERT INTO notes (id, userId, workspaceId, notebookId)
      VALUES ('note', 'member', 'workspace', 'deep');
      INSERT INTO tags VALUES ('workspace-tag','member','workspace','重复','#ff0000'),('personal-tag','owner',NULL,'重复','#00ff00');
      INSERT INTO note_tags VALUES ('note','workspace-tag');
      INSERT INTO favorites VALUES ('owner','note','workspace','2026-12-22'),('member','note','workspace','2026-12-22');
      INSERT INTO attachments VALUES ('file','note','member','workspace','existing-path');
    `);

    // A malformed cross-space link must block all changes, including tags
    // already selected earlier, rather than partially transfer the workspace.
    db.exec(`INSERT INTO tags VALUES ('foreign','member',NULL,'私有','#ffffff'); INSERT INTO note_tags VALUES ('note','foreign');`);
    assert.throws(()=>transferWorkspaceNotesToOwner(db,"workspace","owner"), /跨空间标签引用/);
    assert.deepEqual(db.prepare("SELECT workspaceId,userId FROM tags WHERE id='workspace-tag'").get(),{workspaceId:"workspace",userId:"member"});
    assert.equal(db.prepare("SELECT workspaceId FROM notes WHERE id='note'").get().workspaceId,"workspace");
    db.exec("DELETE FROM note_tags WHERE tagId='foreign'");
    db.transaction(() => {
      transferWorkspaceNotesToOwner(db, "workspace", "owner");
      db.prepare("DELETE FROM workspaces WHERE id = ?").run("workspace");
    })();

    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workspaces").get().count, 0);
    assert.deepEqual(db.prepare("SELECT id,userId,workspaceId,name,color FROM tags WHERE id='workspace-tag'").get(),{id:"workspace-tag",userId:"owner",workspaceId:null,name:"重复（工作区迁移 workspac）",color:"#ff0000"});
    assert.deepEqual(db.prepare("SELECT id,name,color FROM tags WHERE id='personal-tag'").get(),{id:"personal-tag",name:"重复",color:"#00ff00"});
    assert.deepEqual(db.prepare("SELECT noteId,tagId FROM note_tags").all(),[{noteId:"note",tagId:"workspace-tag"}]);
    assert.deepEqual(db.prepare("SELECT userId,workspaceId,createdAt FROM favorites ORDER BY userId").all(),[{userId:"member",workspaceId:"workspace",createdAt:"2026-12-22"},{userId:"owner",workspaceId:null,createdAt:"2026-12-22"}]);
    assert.deepEqual(db.prepare("SELECT userId,workspaceId,path FROM attachments WHERE id='file'").get(),{userId:"owner",workspaceId:null,path:"existing-path"});
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workspace_members").get().count, 0);
    assert.deepEqual(
      db.prepare("SELECT id, userId, workspaceId, parentId FROM notebooks ORDER BY id").all(),
      [
        { id: "child", userId: "owner", workspaceId: null, parentId: "root" },
        { id: "deep", userId: "owner", workspaceId: null, parentId: "child" },
        { id: "root", userId: "owner", workspaceId: null, parentId: null },
      ],
    );
    assert.deepEqual(db.prepare("SELECT isDeleted,deletedAt FROM notebooks WHERE id='child'").get(), {isDeleted:1,deletedAt:"2026-12-22 13:00:00"});
    assert.deepEqual(
      db.prepare("SELECT id, userId, workspaceId, notebookId FROM notes").get(),
      { id: "note", userId: "owner", workspaceId: null, notebookId: "deep" },
    );
  } finally {
    db.close();
  }
});
