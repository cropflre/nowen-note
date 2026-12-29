import assert from "node:assert/strict";
import test from "node:test";

const owner = "activity-owner";
const viewer = "activity-viewer";
const allowed = "activity-allowed";
const outsider = "activity-outsider";

test("DCC-006: workspace activity excludes restricted titles and password-protected history before pagination", async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const { Hono } = await import("hono");
  const { getDb, closeDb } = await import("../src/db/schema.js");
  const { createKnowledgeChild } = await import("../src/services/knowledgeTree.js");
  const { setKnowledgeNodeRole } = await import("../src/services/knowledgeCapabilities.js");
  const workspaces = (await import("../src/routes/workspaces.js")).default;
  const tree = (await import("../src/routes/knowledge-tree.js")).default;
  const issues = (await import("../src/routes/workspace-issues.js")).default;
  const db = getDb();
  try {
    for (const userId of [owner, viewer, allowed, outsider]) {
      db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(userId, userId);
    }
    const workspaceId = "activity-team";
    db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, 'Team', ?)").run(workspaceId, owner);
    for (const [uid, role] of [[owner, "owner"], [viewer, "viewer"], [allowed, "editor"]]) {
      db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, ?)").run(workspaceId, uid, role);
    }
    const make = (title: string, parentId: string | null, nodeType: "folder" | "note" = "note") =>
      createKnowledgeChild({ actorUserId: owner, workspaceId, parentId, nodeType, title, db });
    const visible = make("visible-public", null);
    const privateFolder = make("private-restricted-folder", null, "folder");
    make("private-restricted-child", privateFolder.id);
    setKnowledgeNodeRole({ nodeId: privateFolder.id, targetUserId: allowed, rolePreset: "readonly", actorUserId: owner, db });
    const locked = make("password-secret-folder", null, "folder");
    make("password-secret-child", locked.id);
    // Set deliberately distinct timestamps so hidden history precedes visible history.
    db.prepare("UPDATE knowledge_tree_history SET createdAt = '2026-12-01 00:00:00' WHERE nodeId = ?").run(visible.id);
    db.prepare("UPDATE knowledge_tree_history SET createdAt = '2026-12-02 00:00:00' WHERE nodeId <> ?").run(visible.id);

    const app = new Hono();
    app.route("/api/workspaces", workspaces);
    app.route("/api/knowledge-tree", tree);
    app.route("/api/workspace-issues", issues);
    const headers = (userId: string, token?: string) => ({
      "X-User-Id": userId, "Content-Type": "application/json",
      ...(token ? { "X-Folder-Unlock-Tokens": token } : {}),
    });
    const passwordPath = `/api/knowledge-tree/nodes/${locked.id}/password`;
    const setPassword = await app.request(passwordPath, {
      method: "PUT", headers: headers(owner), body: JSON.stringify({ newPassword: "activity-test-password" }),
    });
    assert.equal(setPassword.status, 200);
    const activity = `/api/workspaces/${workspaceId}/activity`;
    const list = async (userId: string, params: string, token?: string) => {
      const response = await app.request(`${activity}?${params}`, { headers: headers(userId, token) });
      assert.equal(response.status, 200);
      return await response.json() as {
        items: Array<{ id: string; action: string; actionCode: string; actorId: string; targetTitle: string; createdAt: string }>;
        hasMore: boolean; nextOffset: number | null;
      };
    };
    const forViewer = await list(viewer, "category=docs");
    const titles = forViewer.items.map(item => item.targetTitle);
    assert.ok(titles.includes("visible-public"));
    assert.equal(titles.some(title => /private-restricted|password-secret/.test(title)), false);
    assert.equal(JSON.stringify(forViewer).includes(privateFolder.id), false);
    const first = await list(viewer, "category=docs&limit=1");
    assert.deepEqual(first.items.map(item => item.targetTitle), ["visible-public"]);
    assert.equal(first.hasMore, false);
    const allowedData = await list(allowed, "category=docs");
    assert.ok(allowedData.items.some(item => item.targetTitle === "private-restricted-child"));
    assert.equal(allowedData.items.some(item => /password-secret/.test(item.targetTitle)), false);
    const unlock = await app.request(`/api/knowledge-tree/nodes/${locked.id}/unlock`, {
      method: "POST", headers: headers(viewer), body: JSON.stringify({ password: "activity-test-password" }),
    });
    assert.equal(unlock.status, 200);
    const { unlockToken } = await unlock.json() as { unlockToken: string };
    assert.ok((await list(viewer, "category=docs", unlockToken)).items.some(item => item.targetTitle === "password-secret-child"));
    assert.equal((await list(allowed, "category=docs", unlockToken)).items.some(item => /password-secret/.test(item.targetTitle)), false);

    assert.equal((await list(viewer, "category=docs&since=2026-12-03")).items.length, 0);
    const passwordChange = await app.request(passwordPath, {
      method: "PUT", headers: headers(owner),
      body: JSON.stringify({ currentPassword: "activity-test-password", newPassword: "activity-new-password" }),
    });
    assert.equal(passwordChange.status, 200);
    assert.equal((await list(viewer, "category=docs", unlockToken)).items.some(item => /password-secret/.test(item.targetTitle)), false);

    // An old or corrupt mirror must not authorize a different workspace's canonical title.
    const personal = createKnowledgeChild({ actorUserId: owner, workspaceId: null, parentId: null,
      nodeType: "note", title: "foreign-personal-title", db });
    const insertMirror = db.prepare(`INSERT INTO knowledge_tree_nodes
      (id, userId, workspaceId, scopeKey, nodeType, resourceType, resourceId)
      VALUES (?, ?, ?, ?, 'note', 'note', ?)`);
    insertMirror.run("foreign-mirror", owner, workspaceId, `workspace:${workspaceId}`, personal.resourceId);
    insertMirror.run("unknown-resource", owner, workspaceId, `workspace:${workspaceId}`, "missing-resource");
    for (const nodeId of ["foreign-mirror", "unknown-resource"]) {
      db.prepare(`INSERT INTO knowledge_tree_history (id, nodeId, action, actorUserId, metadata)
        VALUES (?, ?, 'create', ?, ?)`).run(`history-${nodeId}`, nodeId, owner, '{"title":"history-secret-metadata"}');
    }
    const deleted = make("tombstone-title", null);
    const deletedResponse = await app.request(`/api/knowledge-tree/nodes/${deleted.id}`, {
      method: "DELETE", headers: headers(owner),
    });
    assert.equal(deletedResponse.status, 200);
    const afterDelete = await list(viewer, "category=docs");
    assert.equal(JSON.stringify(afterDelete).includes("tombstone-title"), false);
    assert.equal(afterDelete.items.some(item => item.actionCode === "delete_subtree"), false);
    const afterDeleteAdmin = await list(owner, "category=docs");
    assert.ok(afterDeleteAdmin.items.some(item => item.actionCode === "delete_subtree" && item.targetTitle === "已删除内容"));
    for (const data of [afterDelete, afterDeleteAdmin]) {
      const serialized = JSON.stringify(data);
      for (const forbidden of ["tombstone-title", "foreign-personal-title", "foreign-mirror", "unknown-resource", "history-secret-metadata"]) {
        assert.equal(serialized.includes(forbidden), false);
      }
    }

    // Real issue status events should retain actual actor and timestamp, and never reveal comment bodies.
    const issueRes = await app.request("/api/workspace-issues", {
      method: "POST", headers: headers(owner), body: JSON.stringify({ workspaceId, title: "Activity issue" }),
    });
    assert.equal(issueRes.status, 201);
    const issue = await issueRes.json() as { id: string };
    const comment = await app.request(`/api/workspace-issues/${issue.id}/comments`, {
      method: "POST", headers: headers(allowed), body: JSON.stringify({ content: "comment-private-body" }),
    });
    assert.equal(comment.status, 201);
    const close = await app.request(`/api/workspace-issues/${issue.id}`, {
      method: "PATCH", headers: headers(allowed), body: JSON.stringify({ status: "closed" }),
    });
    assert.equal(close.status, 200);
    const issuesPage = await list(viewer, "category=issues&limit=1");
    assert.equal(issuesPage.items.length, 1);
    assert.equal(issuesPage.hasMore, true);
    const next = await list(viewer, `category=issues&limit=2&offset=${issuesPage.nextOffset}`);
    const all = [...issuesPage.items, ...next.items];
    assert.equal(new Set(all.map(item => item.id)).size, 3);
    assert.ok(all.some(item => item.actionCode === "issue_closed" && item.actorId === allowed));
    assert.ok(all.some(item => item.actionCode === "issue_commented" && item.actorId === allowed));
    assert.ok(all.some(item => item.actionCode === "issue_created" && item.actorId === owner));
    assert.equal(JSON.stringify(all).includes("comment-private-body"), false);
    const filtered = await list(viewer, `category=issues&actorId=${allowed}`);
    assert.equal(filtered.items.length, 2);
    for (const workflowState of ["in_progress", "open"]) {
      const result = await app.request(`/api/workspace-issues/${issue.id}`, {
        method: "PATCH", headers: headers(owner), body: JSON.stringify({ workflowState }),
      });
      assert.equal(result.status, 200);
    }
    const workflowHistory = await list(viewer, "category=issues");
    assert.ok(workflowHistory.items.some(item => item.actionCode === "issue_started" && item.actorId === owner));
    assert.ok(workflowHistory.items.some(item => item.actionCode === "issue_returned" && item.actorId === owner));
    assert.equal((await app.request(activity, { headers: headers(outsider) })).status, 403);
    assert.equal((await app.request(`${activity}?category=permissions`, { headers: headers(viewer) })).status, 403);
  } finally {
    closeDb();
  }
});
