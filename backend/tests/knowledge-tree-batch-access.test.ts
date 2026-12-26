import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";

// 目录树和笔记列表一次查出整批权限。这里用随机的目录、角色、授权、拒绝和回收站数据核对：
// 批量得出的结论必须与逐条判定完全相同，既不能多露出一条，也不能少显示一条。

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-batch-access-"));
process.env.DB_PATH = path.join(tempDir, "batch-access.db");
let closeDatabase: (() => void) | null = null;

test.after(() => {
  closeDatabase?.();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

/** 固定种子，失败时可以原样重跑。 */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

test("DCC-006 batch permission checks answer exactly like checking every item on its own", async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const { getDb, closeDb } = await import("../src/db/schema.js");
  const { createKnowledgeChild } = await import("../src/services/knowledgeTree.js");
  const { listKnowledgeTree } = await import("../src/services/knowledgeTreeListing.js");
  const { resolvePasswordAuthorizedNotes } = await import("../src/lib/knowledgeTreePasswordAccess.js");
  const { ensureKnowledgeDenyTable } = await import("../src/services/knowledgeDenyPolicy.js");
  const { ensureKnowledgeAccessPolicyTable } = await import("../src/services/knowledgeAccessPolicy.js");
  const {
    resolveBatchResourceViewable,
    resolveKnowledgeNodeAccess,
    resolveResourceKnowledgeAccess,
    resolveResourceKnowledgeAccessForTombstone,
  } = await import("../src/services/knowledgeCapabilitiesResolver.js");
  closeDatabase = closeDb;
  const db = getDb();
  ensureKnowledgeDenyTable(db);
  ensureKnowledgeAccessPolicyTable(db);

  const members = { owner: "owner", admin: "admin", editor: "editor", viewer: "viewer", outsider: null } as const;
  const users = Object.keys(members);
  for (const user of users) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(user, user);
  }

  for (const seed of [11, 20261226]) {
    const next = random(seed);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)];
    const workspaceId = `team-${seed}`;
    db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, ?, 'owner')").run(workspaceId, workspaceId);
    for (const [user, role] of Object.entries(members)) {
      if (role) db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, ?)").run(workspaceId, user, role);
    }

    // 团队空间和 owner 的个人空间各建一棵多层目录。
    const nodes: Array<{ id: string; resourceId: string; nodeType: string }> = [];
    for (const scope of [workspaceId, null]) {
      const folders: string[] = [];
      for (let index = 0; index < (scope ? 70 : 20); index += 1) {
        const nodeType = index < 6 || next() < 0.35 ? "folder" : "note";
        const parentId = folders.length > 0 && next() < 0.85 ? pick(folders) : null;
        const node = createKnowledgeChild({ actorUserId: "owner", workspaceId: scope, parentId, nodeType, title: `${nodeType} ${index}`, db });
        nodes.push({ id: node.id, resourceId: node.resourceId, nodeType });
        if (nodeType === "folder") folders.push(node.id);
      }
    }
    const folders = nodes.filter((node) => node.nodeType === "folder");
    const notes = nodes.filter((node) => node.nodeType === "note");

    const flag = () => (next() < 0.8 ? 1 : 0);
    for (let index = 0; index < 120; index += 1) {
      db.prepare(`
        INSERT OR IGNORE INTO knowledge_tree_acl (
          nodeId, userId, rolePreset, canView, canComment, canCreate, canEdit, canDelete, canMove, canDownload, canReshare, canManageMembers
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(pick(nodes).id, pick(users), pick(["readonly", "editor", "maintainer", "admin"]), flag(), flag(), flag(), flag(), flag(), flag(), flag(), flag(), flag());
    }
    for (let index = 0; index < 40; index += 1) {
      db.prepare("INSERT OR IGNORE INTO knowledge_tree_denials (nodeId, userId) VALUES (?, ?)").run(pick(nodes).id, pick(users));
      db.prepare("INSERT OR IGNORE INTO knowledge_tree_access_policies (nodeId, accessMode, isExplicit) VALUES (?, ?, 1)")
        .run(pick(nodes).id, pick(["restricted", "inherit", "inherit"]));
      db.prepare("INSERT OR IGNORE INTO notebook_members (id, notebookId, userId, role, status) VALUES (?, ?, ?, ?, ?)")
        .run(randomUUID(), pick(folders).resourceId, pick(users), pick(["viewer", "editor", "owner"]), pick(["active", "active", "removed"]));
      db.prepare("INSERT OR IGNORE INTO note_acl (noteId, userId, permission) VALUES (?, ?, ?)")
        .run(pick(notes).resourceId, pick(users), pick(["read", "comment", "write", "manage"]));
    }
    // 回收站里的笔记；父目录已删而子项还在；目录树里的归属记录过时。
    for (let index = 0; index < 8; index += 1) {
      const note = pick(notes);
      db.prepare("UPDATE notes SET isTrashed = 1, trashedAt = datetime('now') WHERE id = ?").run(note.resourceId);
      db.prepare("UPDATE knowledge_tree_nodes SET isDeleted = 1 WHERE id = ?").run(note.id);
    }
    for (let index = 0; index < 5; index += 1) {
      db.prepare("UPDATE knowledge_tree_nodes SET isDeleted = 1 WHERE id = ?").run(pick(folders).id);
    }
    db.prepare("UPDATE knowledge_tree_nodes SET userId = 'viewer' WHERE id IN (?, ?)").run(pick(nodes).id, pick(nodes).id);

    // 没有任何密码目录时走近路，结论要和别处有密码目录、逐级往上查时一样。
    const authorized = () => [...resolvePasswordAuthorizedNotes(db, `workspace:${workspaceId}`, new Set())].sort();
    const shortcut = authorized();
    const personalFolder = db.prepare("SELECT resourceId FROM knowledge_tree_nodes WHERE scopeKey = 'personal:owner' AND resourceType = 'notebook' LIMIT 1").pluck().get();
    db.prepare("INSERT INTO notebook_passwords (notebookId, passwordHash) VALUES (?, 'hash')").run(personalFolder);
    assert.deepEqual(shortcut, authorized());
    db.prepare("DELETE FROM notebook_passwords").run();

    for (const user of users) {
      let visible = 0;
      for (const includeDeleted of [false, true]) {
        const listed = new Map(listKnowledgeTree({ userId: user, workspaceId, includeDeleted, db }).map((node) => [node.id, node.access]));
        const ids = db.prepare(`SELECT id FROM knowledge_tree_nodes WHERE scopeKey = ? ${includeDeleted ? "" : "AND isDeleted = 0"}`)
          .pluck().all(`workspace:${workspaceId}`) as string[];
        for (const id of ids) {
          const single = resolveKnowledgeNodeAccess(id, user, db, { includeDeleted });
          assert.deepEqual(listed.get(id) ?? null, single.capabilities.canView ? single : null, `seed ${seed}, ${user}, ${id}, includeDeleted ${includeDeleted}`);
          if (single.capabilities.canView) visible += 1;
        }
      }
      for (const [type, items] of [["note", notes], ["notebook", folders]] as const) {
        const batch = resolveBatchResourceViewable(
          type,
          items.flatMap((item) => [{ id: item.resourceId, includeDeleted: false }, { id: item.resourceId, includeDeleted: true }]),
          user,
          db,
        );
        for (const { resourceId } of items) {
          const message = `seed ${seed}, ${user}, ${type} ${resourceId}`;
          assert.equal(batch.get(`${resourceId}:0`), resolveResourceKnowledgeAccess(type, resourceId, user, db).capabilities.canView, message);
          assert.equal(batch.get(`${resourceId}:1`), resolveResourceKnowledgeAccessForTombstone(type, resourceId, user, db).capabilities.canView, `${message} in the trash`);
        }
      }
      // 数据要真的有代表性：每个人都能看到一部分，非管理员也确实有看不到的。
      assert.ok(visible > 0, `${user} sees something`);
      if (user !== "owner" && user !== "admin") {
        const all = db.prepare("SELECT COUNT(*) FROM knowledge_tree_nodes WHERE scopeKey = ?").pluck().get(`workspace:${workspaceId}`) as number;
        assert.ok(visible < all * 2, `${user} is refused something`);
      }
    }
  }
});
