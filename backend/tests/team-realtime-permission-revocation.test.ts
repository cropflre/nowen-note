import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import WebSocket from "ws";
import * as Y from "yjs";

// DCC-006: actual HTTP mutations + authenticated WS with a fresh synthetic SQLite fixture.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-group-realtime-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.ELECTRON_USER_DATA = directory;
process.env.JWT_SECRET = "group-realtime-permission-test-20261228";
const ids = ["group-owner", "group-revoked", "group-direct", "group-outsider"];
const [owner, revoked, direct, outsider] = ids;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(ready: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (ready()) return;
    await pause(10);
  }
  throw new Error(`timeout: ${what}`);
}

test("DCC-006: removing a group grant stops existing Yjs access and writes while independent read survives", async (t) => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const schema = await import("../src/db/schema.js");
  const db = schema.getDb();
  const realtime = await import("../src/services/realtime.js");
  const { signLoginToken } = await import("../src/lib/auth-security.js");
  for (const id of ids) db.prepare("INSERT INTO users (id,username,passwordHash) VALUES (?,?,'hash')").run(id,id);
  const app = new Hono();
  app.route("/api/workspaces", (await import("../src/routes/workspaces.js")).default);
  app.route("/api/knowledge-tree", (await import("../src/routes/knowledge-tree.js")).default);
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as { port: number }).port;
  const intervals: NodeJS.Timeout[] = [];
  const originalInterval = globalThis.setInterval;
  (globalThis as any).setInterval = (...args: Parameters<typeof setInterval>) => {
    const timer = originalInterval(...args); intervals.push(timer); return timer;
  };
  realtime.attachRealtimeServer(server as any);
  globalThis.setInterval = originalInterval;
  const sockets: WebSocket[] = [];
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    intervals.forEach(clearInterval);
    await realtime.shutdownRealtime();
    server.close();
    schema.closeDb();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  async function request(url: string, method = "GET", body?: unknown, status=200) {
    const res = await app.request(url, { method, headers: { "X-User-Id": owner, "Content-Type": "application/json" },
      ...(body===undefined?{}:{body:JSON.stringify(body)}) });
    assert.equal(res.status,status,await res.clone().text());
    return await res.json() as any;
  }
  const workspace = (await request("/api/workspaces","POST",{ name:"Team realtime fixture" },201)).id;
  const base = `/api/workspaces/${workspace}`;
  for (const userId of [revoked,direct]) await request(base+"/members","POST",{userId,role:"editor"},201);
  const group = (await request(base+"/groups","POST",{name:"Fixture group"},201)).id;
  const members = base+"/groups/"+group+"/members";
  for (const userId of [revoked,direct]) await request(members,"POST",{userId},201);
  const tree = `/api/knowledge-tree/nodes?workspaceId=${workspace}`;
  const folder = (await request(tree,"POST",{nodeType:"folder",title:"Restricted"},201)).id;
  const child = (await request(tree,"POST",{parentId:folder,nodeType:"markdown",title:"Secret body"},201)).id;
  const noteId = String(db.prepare("SELECT resourceId FROM knowledge_tree_nodes WHERE id=?").pluck().get(child));
  const permissions = `/api/knowledge-tree/nodes/${folder}/permissions`;
  await request(permissions+"/grant-group","POST",{groupId:group,rolePreset:"maintainer"});
  // Deliberate independent direct authorization must survive removal from the group.
  await request(permissions,"PUT",{userId:direct,rolePreset:"readonly"});

  async function connect(userId:string) {
    const token = signLoginToken({userId, username:userId,tokenVersion:0});
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
    sockets.push(socket);
    const messages:any[] = [];
    socket.on("message",raw=>messages.push(JSON.parse(raw.toString())));
    await until(()=>messages.some(m=>m.type==="connected"),"socket auth");
    const send=(m:unknown)=>socket.send(JSON.stringify(m));
    return {messages,send};
  }
  const a = await connect(revoked);
  const b = await connect(direct);
  const c = await connect(outsider);
  for (const client of [a,b,c]) {
    client.send({type:"subscribe",room:`workspace:${workspace}`});
    client.send({type:"y:join",noteId});
  }
  await until(()=>a.messages.some(m=>m.type==="y:sync") && b.messages.some(m=>m.type==="y:sync"),"authorized joins");
  await until(()=>c.messages.some(m=>m.type==="error" && m.code==="forbidden"),"outsider denied");
  assert.equal(c.messages.some(m=>m.type==="y:sync"),false);
  assert.equal(a.messages.find(m=>m.type==="y:sync").permission,"write");
  assert.equal(b.messages.find(m=>m.type==="y:sync").permission,"read");
  a.messages.length=0; b.messages.length=0;
  await request(members+"/"+revoked,"DELETE");
  await until(()=>a.messages.some(m=>m.type==="note:permission-changed"&&m.permission===null),"immediate group revocation");
  assert.ok(realtime.getRealtimeStats().roomDetails.find(r=>r.name===`note:${noteId}`)?.size===1);
  await request(members+"/"+direct,"DELETE");
  await until(()=>b.messages.some(m=>m.type==="note:permission-changed"&&m.permission==="read"),"direct reader remains");
  a.messages.length=0; b.messages.length=0;
  realtime.broadcastYjsUpdate(noteId,"synthetic");
  await until(()=>b.messages.some(m=>m.type==="y:update"),"direct still receives");
  assert.equal(a.messages.some(m=>m.type==="y:update"),false);
  const y = new Y.Doc(); y.getText("content").insert(0,"forbidden!");
  const update = Buffer.from(Y.encodeStateAsUpdate(y)).toString("base64");
  y.destroy();
  for(const client of [a,b]) {
    client.send({type:"y:update",noteId,update,operationId:"forbidden-update"});
    client.send({type:"y:join",noteId});
  }
  await until(()=>a.messages.some(m=>m.code==="forbidden")&&b.messages.some(m=>m.code==="forbidden"),"no writes");
  assert.equal(a.messages.some(m=>m.type==="y:ack"||m.type==="y:sync"),false);
  assert.equal(b.messages.some(m=>m.type==="y:ack"),false);
  // Membership removal evicts the workspace room, but explicit external sharing
  // is independent. Removing that independent rule then evicts the note room.
  b.messages.length=0;
  await request(base+"/members/"+direct,"DELETE");
  await until(()=>b.messages.some(m=>m.type==="note:permission-changed"&&m.permission==="read"),"direct share survives membership removal");
  assert.equal(realtime.getRealtimeStats().roomDetails.find(r=>r.name===`workspace:${workspace}`)?.size,1);
  realtime.broadcastWorkspaceUpdated(workspace,{kind:"member:updated", marker:"workspace-private"});
  await pause(50);
  assert.equal(b.messages.some(m=>m.marker==="workspace-private"),false);
  await request(permissions+"/"+direct,"DELETE");
  await until(()=>b.messages.some(m=>m.type==="note:permission-changed"&&m.permission===null),"direct revocation");
  assert.equal(realtime.getRealtimeStats().roomDetails.some(r=>r.name===`note:${noteId}`),false);
});
