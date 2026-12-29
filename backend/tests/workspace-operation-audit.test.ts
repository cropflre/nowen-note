import assert from "node:assert/strict";
import test from "node:test";

test("DCC-006: workspace operations produce transactional audit history and export only authorized formula-safe rows", async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const { Hono } = await import("hono");
  const { getDb, closeDb } = await import("../src/db/schema.js");
  const { createKnowledgeChild } = await import("../src/services/knowledgeTree.js");
  const workspaces = (await import("../src/routes/workspaces.js")).default;
  const tree = (await import("../src/routes/knowledge-tree.js")).default;
  const db = getDb();
  try {
    const [owner, admin, member, outsider, legacy] = ["audit-owner", "audit-admin", "audit-member", "audit-outsider", "audit-legacy"];
    for (const uid of [owner, admin, member, outsider, legacy]) {
      db.prepare("INSERT INTO users(id, username, passwordHash, displayName) VALUES(?,?,'hash',?)")
        .run(uid, uid, uid === owner ? "=1+1" : uid);
    }
    const app = new Hono();
    app.route("/api/workspaces", workspaces);
    app.route("/api/knowledge-tree", tree);
    const req = (url: string, user: string, method = "GET", body?: unknown) => app.request(url, {
      method, headers: { "X-User-Id": user, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const initial = await req("/api/workspaces", owner, "POST", { name: "Audit team" });
    assert.equal(initial.status, 201);
    const id = (await initial.json() as {id: string}).id;
    const base = "/api/workspaces/" + id;
    for (const [uid, role] of [[admin,"admin"], [member,"editor"]]) {
      assert.equal((await req(base+"/members",owner,"POST",{userId:uid,role})).status,201);
    }
    // Pre-upgrade member rows do not imply past administrative actions.
    db.prepare("INSERT INTO workspace_members(workspaceId,userId,role) VALUES(?,?,'viewer')").run(id,legacy);
    assert.equal((await req(base+"/members/"+member,owner,"PUT",{role:"viewer"})).status,200);
    assert.equal((await req(base+"/members/"+member,owner,"PUT",{role:"viewer"})).status,200);
    assert.equal((await req(base+"/members/"+admin,member,"DELETE")).status,403);
    const group = await req(base+"/groups",owner,"POST",{name:"  =2+2",description:"private-description"});
    assert.equal(group.status,201);
    const groupId = (await group.json() as {id: string}).id;
    const groupPath = base+"/groups/"+groupId;
    assert.equal((await req(groupPath+"/members",owner,"POST",{userId:member})).status,201);
    assert.equal((await req(groupPath+"/members",owner,"POST",{userId:member})).status,201);
    assert.equal((await req(groupPath+"/members/"+member,owner,"DELETE")).status,200);
    assert.equal((await req(groupPath+"/members/"+member,owner,"DELETE")).status,200);
    assert.equal((await req(groupPath,owner,"DELETE")).status,200);
    assert.equal((await req(base+"/members/"+member,owner,"DELETE")).status,200);
    // Inject actual audit-write failure and verify rollback of business change.
    db.exec("CREATE TRIGGER reject_test_audit BEFORE INSERT ON workspace_operation_audit BEGIN SELECT RAISE(ABORT,'test audit write'); END");
    assert.equal((await req(base+"/members",owner,"POST",{userId:outsider,role:"viewer"})).status,500);
    db.exec("DROP TRIGGER reject_test_audit");
    assert.equal(db.prepare("SELECT 1 FROM workspace_members WHERE workspaceId=? AND userId=?").get(id,outsider),undefined);
    const audit = db.prepare("SELECT action, actorId, targetUserId, beforeRole, afterRole FROM workspace_operation_audit WHERE workspaceId=?").all(id) as any[];
    assert.equal(audit.filter(row=>row.action==="member_role_changed").length,1);
    assert.equal(audit.filter(row=>row.action==="group_member_added").length,1);
    assert.equal(audit.filter(row=>row.action==="group_member_removed").length,1);
    assert.equal(audit.filter(row=>row.action==="member_removed").length,1);
    assert.equal(audit.some(row=>row.targetUserId===legacy || row.targetUserId===outsider), false);
    assert.equal(audit.find(row=>row.action==="member_role_changed").beforeRole,"editor");
    assert.equal(audit.find(row=>row.action==="member_role_changed").afterRole,"viewer");
    const path = base+"/activity";
    const page = await (await req(path+"?category=members&actorId="+owner+"&limit=2",admin)).json() as any;
    assert.equal(page.items.length,2); assert.equal(page.hasMore,true); assert.equal(page.canExport,true);
    const next = await (await req(path+"?category=members&actorId="+owner+"&limit=2&offset=2",admin)).json() as any;
    assert.equal(next.items.some((item:any)=>page.items.some((row:any)=>row.id===item.id)),false);
    assert.equal((await req(path+"?export=csv",legacy)).status,403);
    assert.equal((await req(path+"?export=csv",outsider)).status,403);
    assert.equal((await req(path+"?export=csv",member)).status,403);
    const ordinary = await (await req(path,legacy)).json() as any;
    assert.equal(ordinary.items.some((item:any)=>item.actionCode==="member_removed" || item.actionCode==="group_created"), false);
    const locked = createKnowledgeChild({actorUserId:owner,workspaceId:id,parentId:null,nodeType:"folder",title:"protected-folder",db});
    assert.equal((await req("/api/knowledge-tree/nodes/"+locked.id+"/password",owner,"PUT",{newPassword:"test-audit-password"})).status,200);
    const exp = await req(path+"?export=csv",admin);
    assert.equal(exp.status,200); assert.equal(exp.headers.get("cache-control"),"no-store");
    const result = await exp.json() as {csv:string;count:number};
    assert.ok(result.count > 0);
    for (const value of ["protected-folder","private-description","test-audit-password"]) assert.equal(result.csv.includes(value),false);
    assert.ok(result.csv.includes(`"'=1+1"`));
    assert.ok(result.csv.includes(`"'=2+2"`));
    assert.ok(result.csv.includes("member_role_changed"));
    assert.ok(result.csv.includes("group_deleted"));
    const filtered = await (await req(path+"?export=csv&since=2099-01-01",admin)).json() as {csv:string;count:number};
    assert.equal(filtered.count,0);
  } finally { closeDb(); }
});
