/**
 * Two independent client libraries (production desktop backend and native SQL
 * repository/MobileSyncEngine) with a production HTTP server, not a fake feed.
 * A loopback forwarding gate isolates only the mobile client during outages.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { addUsers, desktopAccount, PASSWORD, removeDirectory, startBackend, waitFor, type TestBackend } from "./helpers/syncBoundary";
import { openSyncClient, type Client } from "./sync-v2-native-client";
import { workspaceDeletionPreview } from "../src/services/workspace-lifecycle";

Object.assign(globalThis, { window: new EventTarget() });

const plain = (value: unknown) => String(value ?? "").replace(/[ \t]*\^blk_[0-9a-f-]+$/gm, "");
const owner = "team-owner", editor = "team-editor";
const ok = (result: {status: number; body: any}, status = 200) => {
  assert.equal(result.status, status, JSON.stringify(result.body));
  return result.body;
};

test("DCC-003 / DCC-004 / DCC-006 / DCC-007: live workspace clients converge, freeze revoked writes and recover the owner's transferred notes", { timeout: 120_000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-workspace-multidevice-"));
  const directory = (name: string) => { const dir = path.join(root, name); fs.mkdirSync(dir); return dir; };
  let nas: TestBackend | undefined, desktop: TestBackend | undefined, editorDesktop: TestBackend | undefined, phone: Client | undefined;
  let gate: http.Server | undefined;
  let offline = false;
  try {
    nas = await startBackend({ directory: directory("server") });
    addUsers(nas.database(), [{id:owner}, {id:editor}, {id:"fixture-admin",role:"admin"}]);
    const ownerAuth = await nas.login(owner), editorAuth = await nas.login(editor);
    const workspace = ok(await nas.call("POST", "/api/workspaces", ownerAuth, {name:"Synthetic workspace"}), 201);
    const workspaceId = String(workspace.id), scope = `workspace:${workspaceId}`;
    ok(await nas.call("POST", `/api/workspaces/${workspaceId}/members`, ownerAuth, {userId:editor,role:"editor"}), 201);
    const folder = ok(await nas.call("POST", "/api/notebooks", ownerAuth, { name:"Synthetic folder", workspaceId }), 201);
    const note = ok(await nas.call("POST", "/api/notes", ownerAuth, { notebookId:folder.id,title:"Shared",content:"base",contentText:"base",contentFormat:"markdown" }), 201);
    const noteId = String(note.id);

    desktop = await startBackend({directory:directory("owner-desktop"),desktop:true});
    const desktopMe = await desktopAccount(desktop);
    const local = (method:string, suffix:string, body?:unknown) => desktop!.call(method, "/api/sync/local" + suffix, desktopMe.headers, body);
    ok(await local("POST", "/settings/server/login", {serverUrl:nas.origin,username:owner,password:PASSWORD}));
    assert.equal(ok(await local("POST", "/bootstrap", {})).status, "ready");

    gate = http.createServer((req,res) => {
      if (offline) { req.socket.destroy(); return; }
      const upstream = http.request(nas!.origin + req.url, {method:req.method,headers:{...req.headers,host:`127.0.0.1:${nas!.port}`}}, (answer) => {
        res.writeHead(answer.statusCode!,answer.headers); answer.pipe(res);
      });
      upstream.on("error",() => req.socket.destroy());
      req.pipe(upstream);
    });
    await new Promise<void>(resolve => gate!.listen(0,"127.0.0.1",resolve));
    const origin = `http://127.0.0.1:${(gate.address() as net.AddressInfo).port}`;
    phone = await openSyncClient(directory("editor-native"),origin,editor,"editor-native",undefined,editorAuth.Authorization.slice("Bearer ".length));
    const client = phone;
    editorDesktop = await startBackend({directory:directory("editor-desktop"),desktop:true});
    const editorDesktopMe = await desktopAccount(editorDesktop);
    const editorLocal = (method:string,suffix:string,body?:unknown) => editorDesktop!.call(method,"/api/sync/local"+suffix,editorDesktopMe.headers,body);
    ok(await editorLocal("POST","/settings/server/login",{serverUrl:origin,username:editor,password:PASSWORD}));
    assert.equal(ok(await editorLocal("POST","/bootstrap",{})).status,"ready");
    const editorNote = ok(await nas.call("POST","/api/notes",ownerAuth,{notebookId:folder.id,title:"Separate editor draft",content:"editor base",contentText:"editor base",contentFormat:"markdown"}),201).id;
    const editorSync = () => editorLocal("POST","/sync-now",{});
    const editorScope = async () => ok(await editorLocal("GET","/scopes")).items.find((row:any)=>row.scopeKey===scope);
    const editorPending = () => editorDesktop!.database().prepare("SELECT payload FROM sync_outbox WHERE scopeKey=? AND entityId=?").all(scope,editorNote);
    const readEditor = async () => editorDesktop!.call("GET",`/api/notes/${editorNote}`,editorDesktopMe.headers);

    const sqlNote = (backend:TestBackend) => {
      const db = backend.database();
      return db.prepare("SELECT content,workspaceId,userId FROM notes WHERE id=?").get(noteId) as {content:string;workspaceId:string|null;userId:string}|undefined;
    };
    const phoneNote = async (key = scope) => (await client.db.query<{content:string; workspaceId:string|null}>("SELECT content,workspaceId FROM notes WHERE id=? AND scopeKey=?",[noteId,key]))[0];
    const desktopSync = async () => { await local("POST","/sync-now",{}); };
    const phoneState = async () => (await client.db.query<{accessStatus:string;canWrite:number}>("SELECT accessStatus,canWrite FROM sync_workspace_scopes WHERE profileId=? AND scopeKey=?",[client.profileId,scope]))[0];
    const pending = () => client.db.query<{payload:string}>("SELECT payload FROM sync_outbox WHERE profileId=? AND scopeKey=? AND entityId=?",[client.profileId,scope,noteId]);
    const editDesktop = async (body:string) => {
      const current = ok(await desktop!.call("GET",`/api/notes/${noteId}`,desktopMe.headers));
      ok(await desktop!.call("PUT",`/api/notes/${noteId}`,desktopMe.headers,{content:body,contentText:body,contentFormat:"markdown",version:current.version}));
    };
    const editPhone = async (body:string) => { await client.repository.notes.update(noteId,{content:body,contentText:body,contentFormat:"markdown"}); };

    await waitFor(async () => { await desktopSync(); await client.sync(); return plain(sqlNote(desktop!)?.content)==="base" && plain((await phoneNote())?.content)==="base"; }, "both independent databases downloaded shared note");
    // Mobile works offline; desktop edits the same base on the real server.
    offline = true;
    await editPhone("mobile offline");
    await client.sync();
    assert.equal(plain((await phoneNote())?.content),"mobile offline");
    assert.ok((await pending()).length > 0);
    await editDesktop("desktop concurrent");
    await waitFor(async () => { await desktopSync(); return plain(sqlNote(nas!)?.content)==="desktop concurrent"; }, "owner push");
    offline = false;
    await waitFor(async () => {
      await client.sync();
      return (await client.db.query("SELECT 1 FROM sync_conflicts WHERE scopeKey=? AND entityId=? AND status='unresolved'",[scope,noteId])).length > 0;
    }, "mobile conflict captured on reconnection");
    const conflicts = await client.db.query<{id:string;localPayload:string;remotePayload:string}>("SELECT id,localPayload,remotePayload FROM sync_conflicts WHERE scopeKey=? AND entityId=? AND status='unresolved'",[scope,noteId]);
    assert.equal(conflicts.length,1);
    assert.equal(plain(JSON.parse(conflicts[0].localPayload).content),"mobile offline");
    assert.equal(plain(JSON.parse(conflicts[0].remotePayload).content),"desktop concurrent");
    await client.engine.resolveLocalConflict(conflicts[0].id,"keep-local");
    await waitFor(async () => { await client.sync(); await desktopSync(); return plain(sqlNote(nas!)?.content)==="mobile offline" && plain(sqlNote(desktop!)?.content)==="mobile offline" && (await pending()).length===0; }, "chosen version converged");

    // Archive is organization, not access revocation or data movement.
    ok(await nas.call("POST",`/api/workspaces/${workspaceId}/archive`,ownerAuth,{}));
    await client.sync(); await desktopSync();
    assert.deepEqual(await phoneState(),{accessStatus:"active",canWrite:1});
    assert.equal(plain((await phoneNote())?.content),"mobile offline");
    ok(await nas.call("POST",`/api/workspaces/${workspaceId}/restore`,ownerAuth,{}));

    await waitFor(async () => { await editorSync(); return (await readEditor()).status===200; }, "second desktop received shared note");
    // Revoking write access with a durable offline edit must freeze rather than upload or drop it.
    offline = true;
    await editPhone("retained after revocation");
    const editorCurrent = ok(await readEditor());
    ok(await editorDesktop.call("PUT",`/api/notes/${editorNote}`,editorDesktopMe.headers,{content:"desktop retained draft",contentText:"desktop retained draft",contentFormat:"markdown",version:editorCurrent.version}));
    const editorBefore = editorPending();
    assert.ok(editorBefore.length>0);
    const before = await pending();
    assert.ok(before.length > 0);
    ok(await nas.call("PUT",`/api/workspaces/${workspaceId}/members/${editor}`,ownerAuth,{role:"viewer"}));
    offline = false;
    await waitFor(async () => { await client.sync(); return (await phoneState())?.canWrite===0; }, "read-only role received");
    assert.equal(plain(sqlNote(nas!)?.content),"mobile offline");
    assert.deepEqual(await pending(),before);
    await assert.rejects(editPhone("must not write"),/只读|撤销/);
    // /sync-now may return while the permission snapshot is still rebuilding.
    await waitFor(async () => {
      await editorSync();
      const row = await editorScope();
      assert.notEqual(row?.accessStatus, "access_revoked");
      assert.deepEqual(editorPending(),editorBefore);
      return (row?.canWrite===false || row?.canWrite===0) && row.accessStatus==="active";
    }, "desktop role degradation received and snapshot applied");
    assert.equal((await editorScope()).accessStatus,"active", "viewer should remain readable, not access-revoked");
    assert.deepEqual(editorPending(),editorBefore);
    assert.equal(plain(ok(await readEditor()).content),"desktop retained draft");
    // A viewer continues downloading other users' changes, without sending its frozen edit.
    await editDesktop("owner after downgrade");
    await waitFor(async () => {
      await desktopSync(); await editorSync(); await client.sync();
      const editorRemote = await editorDesktop!.call("GET",`/api/notes/${noteId}`,editorDesktopMe.headers);
      return editorRemote.status===200 && plain(editorRemote.body.content)==="owner after downgrade";
    }, "read-only desktop still pulls server changes");

    ok(await nas.call("DELETE",`/api/workspaces/${workspaceId}/members/${editor}`,ownerAuth));
    await waitFor(async () => { await client.sync(); return (await phoneState())?.accessStatus==="access_revoked"; }, "membership revoked");
    assert.deepEqual(await pending(),before);
    assert.equal(plain((await phoneNote())?.content),"retained after revocation");
    await waitFor(async () => { await editorSync(); return (await editorScope())?.accessStatus==="access_revoked"; }, "desktop membership revoked");
    assert.deepEqual(editorPending(),editorBefore);
    const editorFrozen = ok(await editorLocal("GET","/diagnostics")).recovery;
    assert.ok(editorFrozen.frozenPendingMutations>0);
    assert.equal(editorFrozen.activePendingMutations,0);
    assert.ok((await nas.call("GET",`/api/notes/${noteId}`,editorAuth)).status >= 400);

    // Owner's server-side deletion migrates original IDs to personal. The other
    // user's cached copy and unsent queue must not leak to that owner's account.
    await waitFor(async () => Number(nas!.database().prepare("SELECT count(*) FROM automation_events WHERE workspaceId=? AND dispatchState<>'dispatched'").pluck().get(workspaceId))===0, "ordinary automation events finish dispatching", 15_000);
    // Pending/processing (and failed) automation events must still prevent deletion.
    // Exercise that policy on the real server schema in a rolled-back transaction.
    const historyDb = nas.database();
    historyDb.exec("BEGIN IMMEDIATE");
    try {
      for (const state of ["pending","processing","failed"]) {
        historyDb.prepare("UPDATE automation_events SET dispatchState=? WHERE workspaceId=?").run(state,workspaceId);
        const blocked = workspaceDeletionPreview(historyDb,workspaceId,owner)!;
        assert.equal(blocked.canDelete,false);
        assert.ok(blocked.resources.find(row=>row.resource==="unsettled_automation_events"&&row.disposition==="blocked")?.count);
      }
    } finally { historyDb.exec("ROLLBACK"); }
    const preview = ok(await nas.call("GET",`/api/workspaces/${workspaceId}/deletion-preview`,ownerAuth));
    assert.equal(preview.canDelete,true,JSON.stringify(preview.resources));
    const history = nas.database().prepare("SELECT * FROM automation_events WHERE workspaceId=? ORDER BY id").all(workspaceId) as Array<{id:string}>;
    assert.ok(history.length>0);
    assert.equal(preview.resources.find((row:any)=>row.resource==="automation_events")?.disposition,"retain");
    ok(await nas.call("DELETE",`/api/workspaces/${workspaceId}`,ownerAuth,{token:preview.token,confirmName:preview.workspaceName}));
    await waitFor(async () => { await desktopSync(); await client.sync(); return sqlNote(desktop!)?.workspaceId===null && sqlNote(nas!)?.workspaceId===null; }, "owner original ID migrated on desktop and server", 30_000);
    assert.equal(plain(sqlNote(desktop!)?.content),"owner after downgrade");
    assert.equal(sqlNote(nas!)?.userId,owner);
    assert.deepEqual(nas.database().prepare("SELECT * FROM automation_events WHERE workspaceId=? ORDER BY id").all(workspaceId),history);
    const adminAuth = await nas.login("fixture-admin");
    const replay = await nas.call("POST",`/api/automations/events/${history[0].id}/replay`,adminAuth,{});
    assert.equal(replay.status,403);
    assert.equal(replay.body.code,"RESOURCE_FORBIDDEN");
    assert.deepEqual(nas.database().prepare("SELECT * FROM automation_events WHERE workspaceId=? ORDER BY id").all(workspaceId),history);


    assert.equal(await phoneNote("personal"),undefined);
    assert.deepEqual(await pending(),before);
    assert.equal(plain((await phoneNote())?.content),"retained after revocation");
    // Frozen workspace work must not prevent this same member's unrelated
    // personal writes from reaching the server and the other physical library.
    const personalFolder = randomUUID(), personalNote = randomUUID();
    await client.repository.notebooks.create({id:personalFolder,name:"Personal recovery"});
    await client.repository.notes.create({id:personalNote,notebookId:personalFolder,title:"Personal after revocation",content:"fresh",contentText:"fresh",contentFormat:"markdown"} as Parameters<typeof client.repository.notes.create>[0]);
    await waitFor(async () => {
      await client.sync(); await editorSync();
      const other = await editorDesktop!.call("GET",`/api/notes/${personalNote}`,editorDesktopMe.headers);
      return other.status===200 && plain(other.body.content)==="fresh";
    }, "personal sync still works with frozen workspace");
    assert.ok((await nas.call("GET",`/api/notes/${personalNote}`,ownerAuth)).status>=400);
    assert.deepEqual(await pending(),before);
    assert.deepEqual(editorPending(),editorBefore);
    const diagnostics = ok(await local("GET","/diagnostics"));
    assert.equal(diagnostics.recovery.activePendingMutations,0);
    assert.equal(diagnostics.recovery.activeConflicts,0);
  } finally {
    if (phone) { phone.engine.stop(); await phone.db.close(); }
    if (gate) await new Promise<void>(resolve => { gate!.close(() => resolve()); gate!.closeAllConnections(); });
    await editorDesktop?.stop(); await desktop?.stop(); await nas?.stop();
    removeDirectory(root);
  }
});
