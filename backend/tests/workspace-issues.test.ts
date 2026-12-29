import assert from "node:assert/strict";
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-workspace-issues-"));
process.env.DB_PATH = path.join(tempDir, "issues.db");
let closeDatabase: (() => void) | undefined;
test.after(() => {
  closeDatabase?.();
  fs.rmSync(tempDir, { recursive: true, force: true });
  delete process.env.DB_PATH;
});

test("工作区议题、回复和通知闭环", async (t) => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const { getDb, closeDb } = await import("../src/db/schema.js");
  const { default: issues } = await import("../src/routes/workspace-issues.js");
  const { default: notifications } = await import("../src/routes/notifications.js");
  const { workspaceIssuesMigration } = await import("../src/db/workspaceIssuesMigration.js");
  closeDatabase = closeDb;
  const db = getDb();
  workspaceIssuesMigration.up(db);
  workspaceIssuesMigration.up(db);
  for (const id of ["owner", "admin", "editor", "commenter", "viewer", "outsider", "disabled"]) {
    db.prepare("INSERT INTO users (id, username, passwordHash, role, isDisabled) VALUES (?, ?, 'hash', 'user', ?)").run(id, id, id === "disabled" ? 1 : 0);
  }
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES ('team', '团队', 'owner'), ('other', '其他团队', 'outsider')").run();
  for (const role of ["owner", "admin", "editor", "commenter", "viewer"]) {
    db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES ('team', ?, ?)").run(role, role);
  }
  db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES ('team', 'disabled', 'viewer'), ('other', 'outsider', 'owner')").run();

  const call = (url: string, user = "editor", method = "GET", body?: unknown, unlockToken = "") => issues.request(new Request(`http://localhost${url}`, {
    method, headers: { "X-User-Id": user, "Content-Type": "application/json", "X-Folder-Unlock-Tokens": unlockToken }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  const notify = (url = "/", user = "owner", method = "GET") => notifications.request(new Request(`http://localhost${url}`, {
    method, headers: { "X-User-Id": user },
  }));
  let issueId = "";
  let commentId = "";

  await t.test("成员创建议题，通知其他成员但不通知自己、外部用户或禁用账号", async () => {
    const response = await call("/", "editor", "POST", { workspaceId: "team", title: "移动端体验", content: "一起讨论改进方案" });
    assert.equal(response.status, 201);
    const issue = await response.json();
    issueId = issue.id;
    assert.equal(issue.number, 1);
    assert.equal(issue.status, "open");
    assert.equal((await call(`/${issueId}`)).status, 200);
    for (const user of ["owner", "admin", "commenter", "viewer"]) {
      const result = await (await notify("/", user)).json();
      assert.equal(result.unreadCount, 1);
      assert.equal(result.items[0].resourceId, issueId);
      assert.equal(result.items[0].actorName, "editor");
    }
    for (const user of ["editor", "outsider", "disabled"]) assert.equal((await (await notify("/", user)).json()).total, 0);
  });

  await t.test("查看、创建、回复和关闭按成员角色限制，外部用户不能越权", async () => {
    assert.equal((await call("/?workspaceId=team", "outsider")).status, 403);
    assert.equal((await call(`/${issueId}`, "outsider")).status, 403);
    assert.equal((await call(`/${issueId}/activity`, "outsider")).status, 403);
    assert.equal((await call("/", "viewer", "POST", { workspaceId: "team", title: "拒绝" })).status, 403);
    assert.equal((await call(`/${issueId}/comments`, "viewer", "POST", { content: "拒绝" })).status, 403);
    assert.equal((await call(`/${issueId}`, "viewer", "PATCH", { status: "closed" })).status, 403);
    assert.equal((await call(`/${issueId}`, "commenter", "PATCH", { status: "closed" })).status, 403);
    assert.equal((await call("/?workspaceId=team", "viewer")).status, 200);
    assert.equal((await call("/?workspaceId=team", "")).status, 401);
    for (const router of [issues, notifications]) {
      const response = await router.request(new Request("http://localhost/", { headers: { "X-User-Id": "owner", "X-Auth-Mode": "api-token" } }));
      assert.equal(response.status, 403);
    }
  });

  await t.test("评论有计数，可编辑删除自己的回复，父评论必须属于同一议题", async () => {
    const response = await call(`/${issueId}/comments`, "commenter", "POST", { content: "建议缩小工具栏" });
    assert.equal(response.status, 201);
    commentId = (await response.json()).id;
    assert.equal((await (await call(`/${issueId}`)).json()).commentCount, 1);
    assert.equal((await call(`/${issueId}/comments/${commentId}`, "editor", "PATCH", { content: "越权" })).status, 403);
    assert.equal((await call(`/${issueId}/comments/${commentId}`, "owner", "DELETE")).status, 403);
    assert.equal((await call(`/${issueId}/comments/${commentId}`, "commenter", "PATCH", { content: "修改后的方案" })).status, 200);
    const other = await (await call("/", "editor", "POST", { workspaceId: "team", title: "另外一个议题" })).json();
    assert.equal((await call(`/${other.id}/comments`, "editor", "POST", { parentId: commentId, content: "跨议题" })).status, 400);
    assert.equal((await call(`/${other.id}/comments/${commentId}`, "commenter", "DELETE")).status, 404);
    assert.equal((await call(`/${issueId}/comments`, "editor", "POST", { parentId: commentId, content: "同意" })).status, 201);
    const timeline = await (await call(`/${issueId}/activity`)).json();
    assert.equal(timeline.items[0].content, "修改后的方案");
    assert.equal(timeline.items[0].canEdit, false);
    assert.equal(timeline.items[1].canEdit, true);
  });

  await t.test("关闭与重开保留原件、回复和状态历史，重复状态请求不重复通知", async () => {
    assert.equal((await call(`/${issueId}`, "admin", "PATCH", { status: "closed" })).status, 200);
    const closed = await (await call(`/${issueId}`)).json();
    assert.equal(closed.closedBy, "admin");
    assert.ok(closed.closedAt);
    assert.equal(closed.commentCount, 2);
    const before = db.prepare("SELECT COUNT(*) AS n FROM notifications").get() as { n: number };
    assert.equal((await call(`/${issueId}`, "admin", "PATCH", { status: "closed" })).status, 200);
    assert.deepEqual(db.prepare("SELECT COUNT(*) AS n FROM notifications").get(), before);
    assert.equal((await call(`/${issueId}`, "editor", "PATCH", { status: "open" })).status, 200);
    const reopened = await (await call(`/${issueId}`)).json();
    assert.equal(reopened.closedBy, null);
    assert.equal(reopened.closedAt, null);
    const timeline = await (await call(`/${issueId}/activity`)).json();
    assert.deepEqual(timeline.items.filter((item: { type: string }) => item.type !== "comment").map((item: { type: string }) => item.type), ["closed", "reopened"]);
    const own = await (await call("/", "commenter", "POST", { workspaceId: "team", title: "我的议题" })).json();
    assert.equal((await call(`/${own.id}`, "commenter", "PATCH", { status: "closed", title: "修改标题" })).status, 200);
    assert.equal((await call(`/${own.id}`, "editor", "PATCH", { title: "其他编辑者" })).status, 403);
    assert.equal((await call(`/${own.id}`, "editor", "PATCH", { status: "open" })).status, 200);
  });

  await t.test("通知的单条和全部已读仅影响本人，退出工作区后立即隐藏", async () => {
    const result = await (await notify()).json();
    assert.ok(result.unreadCount > 0);
    const id = result.items[0].id;
    assert.equal((await notify(`/${id}/read`, "editor", "POST")).status, 404);
    assert.equal((await notify(`/${id}/read`, "owner", "POST")).status, 200);
    assert.equal((await (await notify("/?unread=true")).json()).total, result.unreadCount - 1);
    assert.equal((await notify("/read-all", "owner", "POST")).status, 200);
    assert.equal((await (await notify()).json()).unreadCount, 0);
    assert.ok((await (await notify("/", "admin")).json()).unreadCount > 0);
    db.prepare("DELETE FROM workspace_members WHERE workspaceId = 'team' AND userId = 'viewer'").run();
    assert.equal((await (await notify("/", "viewer")).json()).total, 0);
    assert.equal((await call(`/${issueId}`, "viewer")).status, 403);
    assert.equal((await notify("/", "")).status, 401);
  });

  await t.test("正文校验和分页过滤，编号在并发请求中唯一且按工作区隔离", async () => {
    for (const title of ["", 123, "x".repeat(201)]) assert.equal((await call("/", "editor", "POST", { workspaceId: "team", title })).status, 400);
    assert.equal((await call(`/${issueId}`, "editor", "PATCH", { status: "deleted" })).status, 400);
    assert.equal((await call("/?workspaceId=team&limit=-1")).status, 400);
    assert.equal((await call("/?workspaceId=team&offset=0.5")).status, 400);
    assert.equal((await call("/?workspaceId=team&status=deleted")).status, 400);
    const responses = await Promise.all(Array.from({ length: 8 }, (_, index) => call("/", "editor", "POST", { workspaceId: "team", title: `并发 ${index}` })));
    const rows = await Promise.all(responses.map((response) => response.json()));
    assert.equal(new Set(rows.map((row) => row.number)).size, 8);
    const other = await (await call("/", "outsider", "POST", { workspaceId: "other", title: "其他团队" })).json();
    assert.equal(other.number, 1);
    const list = await (await call("/?workspaceId=team&status=open&limit=2&offset=1")).json();
    assert.equal(list.items.length, 2);
    assert.ok(list.items.every((row: { status: string; workspaceId: string }) => row.status === "open" && row.workspaceId === "team"));
  });

  await t.test("关联笔记必须属于当前工作区且可读，不能借议题泄露受限笔记", async () => {
    db.prepare("INSERT INTO notebooks (id, userId, name, workspaceId) VALUES ('team-book', 'owner', '团队笔记本', 'team'), ('private-book', 'owner', '私人笔记本', NULL)").run();
    db.prepare("INSERT INTO notes (id, userId, notebookId, title, content, workspaceId) VALUES ('linked', 'owner', 'team-book', '关联文档', '', 'team'), ('private', 'owner', 'private-book', '私人文档', '', NULL)").run();
    const created = await (await call("/", "owner", "POST", { workspaceId: "team", title: "文档讨论", relatedNoteId: "linked" })).json();
    assert.equal(created.relatedNote.id, "linked");
    assert.equal((await call("/", "editor", "POST", { workspaceId: "team", title: "泄露", relatedNoteId: "private" })).status, 403);
    db.prepare("UPDATE notes SET isTrashed = 1 WHERE id = 'linked'").run();
    const detail = await (await call(`/${created.id}`)).json();
    assert.equal(detail.relatedNoteId, null);
    assert.equal(detail.relatedNote, null);
    db.prepare("DELETE FROM notes WHERE id = 'linked'").run();
    assert.equal((db.prepare("SELECT relatedNoteId FROM workspace_issues WHERE id = ?").get(created.id) as { relatedNoteId: string | null }).relatedNoteId, null);
    const { createKnowledgeChild } = await import("../src/services/knowledgeTree.js");
    const { setKnowledgeNodeRole } = await import("../src/services/knowledgeCapabilities.js");
    const restricted = createKnowledgeChild({ actorUserId: "owner", workspaceId: "team", parentId: null, nodeType: "note", title: "受限笔记", db });
    setKnowledgeNodeRole({ nodeId: restricted.id, targetUserId: "editor", rolePreset: "readonly", actorUserId: "owner", db });
    const linked = await (await call("/", "owner", "POST", { workspaceId: "team", title: "受限文档讨论", relatedNoteId: restricted.resourceId })).json();
    assert.equal((await (await call(`/${linked.id}`, "editor")).json()).relatedNoteId, restricted.resourceId);
    const denied = await (await call(`/${linked.id}`, "commenter")).json();
    assert.equal(denied.relatedNoteId, null);
    assert.equal(denied.relatedNote, null);
    assert.equal((await call("/", "commenter", "POST", { workspaceId: "team", title: "无权关联", relatedNoteId: restricted.resourceId })).status, 403);
  });

  await t.test("关联笔记的密码目录必须按请求解锁且令牌不能跨用户，标题不会泄露", async () => {
    const { createKnowledgeChild } = await import("../src/services/knowledgeTree.js");
    const { signFolderUnlockToken } = await import("../src/lib/knowledgeTreePasswordAccess.js");
    const folder = createKnowledgeChild({ actorUserId: "owner", workspaceId: "team", parentId: null, nodeType: "folder", title: "安全目录", db });
    const node = createKnowledgeChild({ actorUserId: "owner", workspaceId: "team", parentId: folder.id, nodeType: "note", title: "PROTECTED-ISSUE-LINK", db });
    db.prepare("INSERT INTO notebook_passwords(notebookId,passwordHash,passwordVersion) VALUES (?, 'test-hash', 1)").run(folder.resourceId);
    const token = signFolderUnlockToken({ userId: "owner", nodeId: folder.id, notebookId: folder.resourceId, passwordVersion: 1 });
    const payload = { workspaceId: "team", title: "普通讨论", relatedNoteId: node.resourceId };
    assert.equal((await call("/", "owner", "POST", payload)).status, 403);
    const linked = await (await call("/", "owner", "POST", payload, token)).json();
    assert.equal(linked.relatedNote?.title, "PROTECTED-ISSUE-LINK");
    const masked = await (await call(`/${linked.id}`, "owner")).json();
    assert.equal(masked.relatedNoteId, null);
    assert.equal(masked.relatedNote, null);
    const list = await (await call("/?workspaceId=team&q=普通讨论", "owner")).json();
    assert.equal(list.items[0].relatedNote, null);
    assert.equal((await (await call(`/${linked.id}`, "owner", "GET", undefined, token)).json()).relatedNoteId, node.resourceId);
    assert.equal((await (await call(`/${linked.id}`, "editor", "GET", undefined, token)).json()).relatedNoteId, null);
    assert.equal((await call(`/${linked.id}`, "owner", "PATCH", { relatedNoteId: node.resourceId })).status, 403);
    assert.equal((await call(`/${linked.id}`, "owner", "PATCH", { title: "不修改关联" })).status, 200);
    assert.equal(db.prepare("SELECT relatedNoteId FROM workspace_issues WHERE id = ?").pluck().get(linked.id), node.resourceId);
    db.prepare("UPDATE notebook_passwords SET passwordVersion = 2 WHERE notebookId = ?").run(folder.resourceId);
    assert.equal((await (await call(`/${linked.id}`, "owner", "GET", undefined, token)).json()).relatedNoteId, null);
  });

  await t.test("删除自己的评论不删除子回复，通知失败时创建整体回滚", async () => {
    assert.equal((await call(`/${issueId}/comments/${commentId}`, "commenter", "DELETE")).status, 200);
    const timeline = await (await call(`/${issueId}/activity`)).json();
    const comment = timeline.items.find((item: { type: string }) => item.type === "comment");
    assert.equal(comment.parentId, null);
    assert.equal((await (await call(`/${issueId}`)).json()).commentCount, 1);
    db.exec("CREATE TRIGGER fail_issue_notification BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT, 'test notification failure'); END;");
    const before = db.prepare("SELECT COUNT(*) AS n FROM workspace_issues").get();
    assert.equal((await call("/", "editor", "POST", { workspaceId: "team", title: "需要回滚" })).status, 500);
    assert.deepEqual(db.prepare("SELECT COUNT(*) AS n FROM workspace_issues").get(), before);
    db.exec("DROP TRIGGER fail_issue_notification");
  });

  await t.test("议题搜索和关联本人筛选在分页前生效，不跨工作区或伪造本人", async () => {
    const create = async (user: string, title: string, content = "") => (await (await call("/", user, "POST", { workspaceId: "team", title, content })).json());
    const mine = await create("owner", "Search literal 100%", "Payload Alpha");
    const mentioned = await create("editor", "提及负责人", "请 @owner 查阅");
    const commented = await create("editor", "参与讨论");
    await call(`/${commented.id}/comments`, "owner", "POST", { content: "已参与" });
    const unrelated = await create("editor", "没有关联", "普通消息");
    const search = async (params: string, user = "owner") => (await (await call(`/?workspaceId=team&${params}`, user)).json());
    const first = await search("status=all&q=search%20literal&limit=1");
    assert.equal(first.total, 1);
    assert.equal(first.items[0].id, mine.id);
    assert.deepEqual(first.filters, { query: "search literal", related: "all", priority: "all", assignment: "all" });
    assert.equal((await search("q=100%25")).total, 1);
    assert.equal((await search("q=Payload%20Alpha")).items[0].id, mine.id);
    assert.equal((await search(`q=%23${mine.number}`)).items[0].id, mine.id);
    const related = await search("related=me&limit=100");
    const ids = new Set(related.items.map((item: { id: string }) => item.id));
    for (const id of [mine.id, mentioned.id, commented.id]) assert.ok(ids.has(id));
    assert.ok(!ids.has(unrelated.id));
    const page = await search("related=me&limit=1&offset=1");
    assert.equal(page.total, related.total);
    assert.equal(page.items[0].id, related.items[1].id);
    assert.equal((await call("/?workspaceId=team&related=me", "outsider")).status, 403);
    assert.equal((await call("/?workspaceId=team&related=editor", "owner")).status, 400);
    assert.equal((await call("/?workspaceId=team&q=" + "x".repeat(201), "owner")).status, 400);
  });

  await t.test("通知按可见工作区和直接提醒筛选、正确分页，筛选已读不影响其他空间", async () => {
    db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES ('other', 'owner', 'viewer')").run();
    const other = await (await call("/", "outsider", "POST", { workspaceId: "other", title: "另外空间" })).json();
    const team = await (await call("/", "editor", "POST", { workspaceId: "team", title: "本空间提醒", content: "请 @owner 看" })).json();
    const global = await (await notify()).json();
    const scoped = await (await notify("/?workspace=team&direct=true&unread=true&limit=1")).json();
    assert.ok(scoped.total >= 1);
    assert.equal(scoped.unreadCount, global.unreadCount);
    assert.equal(scoped.filteredUnreadCount, scoped.total);
    assert.ok(scoped.items.every((item: { workspaceId: string; type: string }) => item.workspaceId === "team" && item.type === "issue_mentioned"));
    assert.ok(scoped.workspaceOptions.some((option: { id: string }) => option.id === "other"));
    assert.equal((await (await notify("/?workspace=foreign")).json()).total, 0);
    assert.equal((await notify("/?direct=invalid")).status, 400);
    assert.equal((await notify("/read-all?workspace=team&direct=true", "owner", "POST")).status, 400);
    assert.equal((await notify("/read-filtered", "owner", "POST")).status, 400);
    assert.equal((await notify("/read-filtered?workspace=team&direct=true", "owner", "POST")).status, 200);
    const after = await (await notify("/?workspace=team&direct=true&unread=true")).json();
    assert.equal(after.total, 0);
    const otherUnread = await (await notify("/?workspace=other&unread=true")).json();
    assert.ok(otherUnread.items.some((item: { resourceId: string }) => item.resourceId === other.id));
    assert.ok((await (await notify("/?workspace=team&direct=true")).json()).items.some((item: { resourceId: string }) => item.resourceId === team.id));
    db.prepare("DELETE FROM workspace_members WHERE workspaceId = 'other' AND userId = 'owner'").run();
    assert.equal((await (await notify("/?workspace=other")).json()).total, 0);
    assert.ok(!(await (await notify()).json()).workspaceOptions.some((option: { id: string }) => option.id === "other"));
  });

  await t.test("议题计划原地升级、权限、任务同域、状态与负责人撤销", async () => {
    const { workspaceIssueWorkflowMigration } = await import("../src/db/workspaceIssueWorkflowMigration.js");
    const original = db.prepare("SELECT title,content,status FROM workspace_issues WHERE id=?").get(issueId);
    workspaceIssueWorkflowMigration.up(db); workspaceIssueWorkflowMigration.up(db);
    assert.deepEqual(db.prepare("SELECT title,content,status FROM workspace_issues WHERE id=?").get(issueId),original);
    db.prepare("INSERT INTO users (id,username,passwordHash,role) VALUES ('workflow-member','workflow-member','hash','user')").run();
    db.prepare("INSERT INTO workspace_members (workspaceId,userId,role) VALUES ('team','workflow-member','commenter')").run();
    db.prepare("INSERT INTO tasks (id,userId,workspaceId,title) VALUES ('workflow-task','editor','team','Visible task'),('workflow-private','editor',NULL,'Private task'),('workflow-other','outsider','other','Other task')").run();
    const options = await (await call("/workflow-options?workspaceId=team","editor")).json();
    assert.ok(options.members.some((x: any)=>x.id==="workflow-member"));
    assert.ok(!options.members.some((x: any)=>x.id==="disabled" || x.id==="outsider"));
    assert.ok(options.tasks.some((x: any)=>x.id==="workflow-task"));
    assert.ok(!options.tasks.some((x: any)=>x.id==="workflow-private" || x.id==="workflow-other"));
    assert.equal((await call("/workflow-options?workspaceId=team","outsider")).status,403);
    const response = await call("/","editor","POST",{workspaceId:"team",title:"Workflow synthetic",assigneeId:"workflow-member",priority:"high",dueDate:"2027-02-28",relatedTaskId:"workflow-task"});
    assert.equal(response.status,201);
    const issue = await response.json(); const id = issue.id;
    assert.equal(issue.assigneeName,"workflow-member");
    assert.equal(issue.relatedTask.title,"Visible task");
    assert.equal(issue.dueDate,"2027-02-28");
    const assigned = await (await notify("/","workflow-member")).json();
    assert.ok(assigned.items.some((item: any)=>item.resourceId===id && item.type==="issue_assigned"));
    assert.equal((await call(`/${id}`,"viewer","PATCH",{priority:"urgent"})).status,403);
    assert.equal((await call(`/${id}`,"workflow-member","PATCH",{assigneeId:"editor"})).status,403);
    for (const body of [{assigneeId:"outsider"},{assigneeId:"disabled"},{priority:"bad"},{dueDate:"2027-02-29"}]) assert.equal((await call(`/${id}`,"editor","PATCH",body)).status,400);
    for (const relatedTaskId of ["workflow-private","workflow-other"]) assert.equal((await call(`/${id}`,"editor","PATCH",{relatedTaskId})).status,403);
    assert.equal((await call(`/${id}`,"workflow-member","PATCH",{workflowState:"in_progress"})).status,200);
    const filtered = await (await call("/?workspaceId=team&status=in_progress&priority=high&assignment=me&related=me", "workflow-member")).json();
    assert.equal(filtered.total,1); assert.equal(filtered.items[0].id,id);
    assert.equal((await call(`/${id}`,"workflow-member","PATCH",{workflowState:"open"})).status,200);
    assert.equal((await call(`/${id}`,"workflow-member","PATCH",{workflowState:"closed"})).status,200);
    const timeline=await (await call(`/${id}/activity`)).json();
    assert.deepEqual(timeline.items.map((x:any)=>x.type).sort(),["closed","returned","started"]);
    db.prepare("UPDATE workspaces SET enabledFeatures = '{\"tasks\":false}' WHERE id='team'").run();
    const hidden = await (await call(`/${id}`)).json();
    assert.equal(hidden.relatedTaskId,null); assert.equal(hidden.relatedTask,null);
    assert.equal((await call(`/${id}`,"editor","PATCH",{priority:"urgent"})).status,200);
    assert.equal((db.prepare("SELECT relatedTaskId FROM workspace_issues WHERE id=?").get(id) as any).relatedTaskId,"workflow-task");
    db.prepare("UPDATE workspaces SET enabledFeatures = '{}' WHERE id='team'").run();
    db.prepare("DELETE FROM workspace_members WHERE workspaceId='team' AND userId='workflow-member'").run();
    assert.equal((await call(`/${id}`,"workflow-member")).status,403);
    assert.equal((await (await call(`/${id}`)).json()).assigneeId,null);
    db.prepare("UPDATE tasks SET workspaceId=NULL WHERE id='workflow-task'").run();
    assert.equal((await (await call(`/${id}`)).json()).relatedTaskId,null);
    assert.equal((await (await notify("/","workflow-member")).json()).total,0);
  });

  await t.test("工作区删除级联清理议题、评论、状态和通知，SQLite 约束一致", async () => {
    for (const table of ["workspace_issues", "workspace_issue_comments", "workspace_issue_events", "workspace_issue_workflow_events", "notifications"]) {
      assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
    }
    const indices = db.pragma("index_list(workspace_issues)") as Array<{ name: string; unique: number }>;
    assert.ok(indices.some(index => index.unique === 1 &&
      (db.pragma("index_info(" + index.name + ")") as Array<{ name: string }>).map(column => column.name).join(",") === "workspaceId,number"));
    const fks = db.pragma("foreign_key_list(workspace_issues)") as Array<{ from: string; table: string; on_delete: string }>;
    assert.ok(fks.some(fk => fk.from === "relatedNoteId" && fk.table === "notes" && fk.on_delete === "SET NULL"));
    db.prepare("DELETE FROM workspaces WHERE id = 'team'").run();
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM workspace_issue_comments").get() as { n: number }).n, 0);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM workspace_issue_events").get() as { n: number }).n, 0);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM workspace_issue_workflow_events").get() as {n:number}).n,0);
    assert.equal((await (await notify()).json()).total, 0);
  });

});

test("DCC-008: SQLite 历史议题迁移只扩列，重复升级保留原正文和关闭历史", async () => {
  const {workspaceIssuesMigration}=await import("../src/db/workspaceIssuesMigration.js");
  const {workspaceIssueWorkflowMigration}=await import("../src/db/workspaceIssueWorkflowMigration.js");
  const db=new Database(":memory:");
  try {
    db.pragma("foreign_keys=ON");
    db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,isDisabled INTEGER DEFAULT 0);
      CREATE TABLE workspaces(id TEXT PRIMARY KEY);
      CREATE TABLE workspace_members(workspaceId TEXT,userId TEXT);
      CREATE TABLE notes(id TEXT PRIMARY KEY);
      CREATE TABLE tasks(id TEXT PRIMARY KEY,workspaceId TEXT);
      INSERT INTO users(id) VALUES ('old-author');
      INSERT INTO workspaces VALUES ('old-team');
      INSERT INTO workspace_members VALUES ('old-team','old-author');`);
    workspaceIssuesMigration.up(db);
    db.prepare("INSERT INTO workspace_issues(id,workspaceId,number,title,content,status,createdBy,closedBy,closedAt,createdAt,updatedAt) VALUES ('old','old-team',6,'Old issue','Original content','closed','old-author','old-author','2026-01-02','2026-01-01','2026-01-02')").run();
    db.prepare("INSERT INTO workspace_issue_events(id,issueId,userId,type,createdAt) VALUES ('event','old','old-author','closed','2026-01-02')").run();
    db.prepare("INSERT INTO workspace_issue_comments(id,issueId,userId,content,createdAt,updatedAt) VALUES ('comment','old','old-author','Original reply','2026-01-01','2026-01-01')").run();
    workspaceIssueWorkflowMigration.up(db); workspaceIssueWorkflowMigration.up(db);
    assert.deepEqual(db.prepare("SELECT number,title,content,status,closedAt,assigneeId,priority,dueDate,relatedTaskId,inProgress FROM workspace_issues").get(),{number:6,title:"Old issue",content:"Original content",status:"closed",closedAt:"2026-01-02",assigneeId:null,priority:"normal",dueDate:null,relatedTaskId:null,inProgress:0});
    assert.equal((db.prepare("SELECT content FROM workspace_issue_comments").get() as any).content,"Original reply");
    assert.equal((db.prepare("SELECT type FROM workspace_issue_events").get() as any).type,"closed");
    assert.deepEqual(db.pragma("foreign_key_check"),[]);
  } finally {db.close();}
});
