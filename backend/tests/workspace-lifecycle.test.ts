import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";

const owner = "lifecycle-owner";
const editor = "lifecycle-editor";
const outsider = "lifecycle-outsider";

async function setup() {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const { Hono } = await import("hono");
  const { getDb } = await import("../src/db/schema.js");
  const workspaces = (await import("../src/routes/workspaces.js")).default;
  const db = getDb();
  for (const user of [owner, editor, outsider]) {
    db.prepare("INSERT OR IGNORE INTO users (id,username,passwordHash) VALUES (?,?,?)").run(user,user,"hash");
  }
  const app = new Hono();
  app.route("/api/workspaces", workspaces);
  const request = (user: string, relative: string, method = "GET", body?: unknown) => app.request("/api/workspaces" + relative, {
    method, headers: { "X-User-Id": user, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const create = async (name: string) => {
    const response = await request(owner,"","POST",{name});
    assert.equal(response.status,201);
    return ((await response.json()) as {id:string}).id;
  };
  return { db, request, create };
}

test("DCC-006/007: workspace archive and restore are owner-only and preserve data, permissions and pending work", async () => {
  const { db, request, create } = await setup();
  const id = await create("保留协作");
  const nb = randomUUID();
  const note = randomUUID();
  db.prepare("INSERT INTO workspace_members(workspaceId,userId,role) VALUES (?,?,?)").run(id, editor, "editor");
  db.prepare("INSERT INTO notebooks(id,userId,workspaceId,name) VALUES (?,?,?,?)").run(nb, owner, id, "测试目录");
  db.prepare("INSERT INTO notes(id,userId,workspaceId,notebookId,title,content) VALUES (?,?,?,?,?,?)").run(note,owner,id,nb,"标题","正文");
  for (const actor of [editor, outsider]) {
    assert.equal((await request(actor,`/${id}/deletion-preview`)).status,403);
    assert.equal((await request(actor,`/${id}/archive`,"POST")).status,403);
    assert.equal((await request(actor,`/${id}/restore`,"POST")).status,403);
    assert.equal((await request(actor,`/${id}`,"DELETE")).status,403);
  }
  const beforeNote = db.prepare("SELECT * FROM notes WHERE id=?").get(note);
  const beforeMembers = db.prepare("SELECT * FROM workspace_members WHERE workspaceId=? ORDER BY userId").all(id);
  const beforeOutbox = db.prepare("SELECT * FROM sync_outbox").all();
  const { listAuthorizedScopes } = await import("../src/sync/scope.js");
  const beforeScopes = listAuthorizedScopes(db,editor);
  const archive = await request(owner,`/${id}/archive`,"POST");
  assert.equal(archive.status,200);
  const archived = (await archive.json()) as {archivedAt:string};
  assert.ok(archived.archivedAt);
  assert.equal((await request(editor,`/${id}`)).status,200);
  assert.deepEqual(listAuthorizedScopes(db,editor), beforeScopes, "归档不得撤权或重置同步权限指纹");
  assert.equal((await request(owner,`/${id}/archive`,"POST")).status,200);
  assert.equal((await request(owner,`/${id}/restore`,"POST")).status,200);
  assert.equal(db.prepare("SELECT archivedAt FROM workspaces WHERE id=?").pluck().get(id),null);
  assert.deepEqual(db.prepare("SELECT * FROM notes WHERE id=?").get(note),beforeNote);
  assert.deepEqual(db.prepare("SELECT * FROM workspace_members WHERE workspaceId=? ORDER BY userId").all(id),beforeMembers);
  assert.deepEqual(db.prepare("SELECT * FROM sync_outbox").all(),beforeOutbox);
  assert.deepEqual(listAuthorizedScopes(db,editor), beforeScopes);
});

test("DCC-007: workspace deletion requires exact latest preview and blocks durable data that is not transferred", async () => {
  const { db, request, create } = await setup();
  const id = await create("确认删除");
  const review = async () => {
    const res = await request(owner,`/${id}/deletion-preview`);
    assert.equal(res.status,200);
    assert.equal(res.headers.get("Cache-Control"),"no-store");
    return await res.json() as import("../src/services/workspace-lifecycle").WorkspaceDeletionPreview;
  };
  const first = await review();
  assert.equal(first.canDelete,true);
  assert.equal((await request(owner,`/${id}`,"DELETE")).status,409);
  const nb = randomUUID();
  db.prepare("INSERT INTO notebooks(id,userId,workspaceId,name) VALUES (?,?,?,?)").run(nb,owner,id,"新增目录");
  let deletion = await request(owner,`/${id}`,"DELETE",{ token:first.token,confirmName:"确认删除" });
  assert.equal(deletion.status,409);
  assert.equal((await deletion.json() as {code:string}).code,"WORKSPACE_DELETE_CONFIRM_REQUIRED");
  const second = await review();
  assert.equal(second.resources.find(r=>r.resource==="notebooks")?.count,1);
  assert.equal((await request(owner,`/${id}`,"DELETE",{token:second.token,confirmName:"错误名称"})).status,409);
  const issueId = randomUUID();
  db.prepare(`INSERT INTO workspace_issues(id,workspaceId,number,title,content,createdBy,createdAt,updatedAt)
    VALUES(?,?,1,?,?,?,datetime('now'),datetime('now'))`).run(issueId,id,"议题","记录",owner);
  const blocked = await review();
  assert.equal(blocked.canDelete,false);
  assert.equal(blocked.resources.find(r=>r.resource==="workspace_issues")?.count,1);
  deletion = await request(owner,`/${id}`,"DELETE",{token:blocked.token,confirmName:"确认删除"});
  assert.equal(deletion.status,409);
  assert.equal((await deletion.json() as {code:string}).code,"WORKSPACE_DELETE_BLOCKED");
  assert.equal(db.prepare("SELECT content FROM workspace_issues WHERE id=?").pluck().get(issueId),"记录");
  assert.equal(db.prepare("SELECT workspaceId FROM notebooks WHERE id=?").pluck().get(nb),id);

  const note = randomUUID();
  db.prepare("INSERT INTO notes(id,userId,workspaceId,notebookId,title,content) VALUES (?,?,?,?,?,?)").run(note,editor,id,nb,"待转移","正文");
  db.prepare("UPDATE embedding_queue SET status='processing' WHERE noteId=?").run(note);
  const activeIndex = await review();
  assert.equal(activeIndex.canDelete,false);
  assert.equal(activeIndex.resources.find(row=>row.resource==="untransferred_embedding_queue")?.count,1);
  db.prepare("UPDATE embedding_queue SET status='pending' WHERE noteId=?").run(note);

  // Explicitly removing the synthetic blocker simulates a separate supported
  // migration workflow. Only then can the reviewed folder transfer complete.
  db.prepare("DELETE FROM workspace_issues WHERE id=?").run(issueId);
  const allowed = await review();
  assert.equal(allowed.canDelete,true, JSON.stringify(allowed.resources.filter(r=>r.disposition==="blocked" && r.count)));
  assert.equal((await request(owner,`/${id}`,"DELETE",{token:allowed.token,confirmName:"确认删除"})).status,200);
  assert.equal(db.prepare("SELECT workspaceId FROM notebooks WHERE id=?").pluck().get(nb),null);
  assert.equal(db.prepare("SELECT userId FROM notebooks WHERE id=?").pluck().get(nb),owner);
  assert.deepEqual(db.prepare("SELECT userId,workspaceId FROM embedding_queue WHERE noteId=?").get(note), { userId:owner,workspaceId:null });
});

test("DCC-006/007: local Sync V2 replica cannot archive restore or delete authoritative workspace", async () => {
  const { db, request, create } = await setup();
  const id = await create("远端工作区");
  const profile = randomUUID();
  db.prepare("INSERT INTO sync_profiles(id,name,serverUrl) VALUES(?,?,?)").run(profile,"测试服务器","https://example.test");
  db.prepare("INSERT INTO sync_workspace_scopes(profileId,scopeKey,workspaceId,workspaceName,role,canWrite) VALUES(?,?,?,?,?,1)")
    .run(profile,`workspace:${id}`,id,"远端工作区","owner");
  const previewResponse = await request(owner,`/${id}/deletion-preview`);
  const preview = await previewResponse.json() as import("../src/services/workspace-lifecycle").WorkspaceDeletionPreview;
  assert.equal(preview.requiresServer,true);
  assert.equal(preview.canDelete,false);
  for (const action of ["archive","restore"]) {
    const response = await request(owner,`/${id}/${action}`,"POST");
    assert.equal(response.status,409);
    assert.equal((await response.json() as {code:string}).code,"WORKSPACE_DELETE_REQUIRES_SERVER");
  }
  const deletion = await request(owner,`/${id}`,"DELETE",{token:preview.token,confirmName:preview.workspaceName});
  assert.equal(deletion.status,409);
  assert.equal((await deletion.json() as {code:string}).code,"WORKSPACE_DELETE_REQUIRES_SERVER");
  assert.equal(db.prepare("SELECT archivedAt FROM workspaces WHERE id=?").pluck().get(id),null);
  assert.equal(db.prepare("SELECT accessStatus FROM sync_workspace_scopes WHERE profileId=?").pluck().get(profile),"active");
});


test("DCC-006/007: workspace notification preference is reviewed and safely removed by membership cascade", async () => {
  const { db, request, create } = await setup();
  const id = await create("仅通知偏好的团队");
  db.prepare("INSERT INTO workspace_notification_preferences(workspaceId,userId,subscription) VALUES (?,?,'direct')").run(id,owner);
  const response = await request(owner,`/${id}/deletion-preview`);
  assert.equal(response.status,200);
  const preview = await response.json() as import("../src/services/workspace-lifecycle").WorkspaceDeletionPreview;
  assert.equal(preview.canDelete,true);
  assert.deepEqual(preview.resources.find(r=>r.resource==="workspace_notification_preferences"), {resource:"workspace_notification_preferences",count:1,disposition:"remove"});
  assert.equal((await request(owner,`/${id}`,"DELETE",{token:preview.token,confirmName:"仅通知偏好的团队"})).status,200);
  assert.equal(db.prepare("SELECT COUNT(*) FROM workspace_notification_preferences WHERE workspaceId=?").pluck().get(id),0);
});
