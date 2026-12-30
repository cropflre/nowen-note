import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";

// Diagram nodes keep attachment ids inside mindmaps.data. Those references must protect the file
// exactly like a note reference does, and must never widen anyone's access to it.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-mindmap-attachments-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.ELECTRON_USER_DATA = directory;
process.env.ATTACHMENT_LEGACY_PUBLIC_URL = "false";
process.env.ATTACHMENT_SIGNING_SECRET = "test-mindmap-attachment-signing-secret";

const OWNER = "map-owner";
const EDITOR = "map-editor";
const VIEWER = "map-viewer";
const OUTSIDER = "map-outsider";
const TEAM = "map-team";

let app: Hono;
let schema: typeof import("../src/db/schema");
let variant = 0;

function req(url: string, method = "GET", body?: unknown, userId = OWNER) {
  return app.request(url, {
    method,
    headers: { "X-User-Id": userId, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function json(response: Response | Promise<Response>, status = 200): Promise<any> {
  const resolved = await response;
  assert.equal(resolved.status, status, await resolved.clone().text());
  return resolved.json();
}

async function upload(options: { userId?: string; workspaceId?: string; bytes?: string } = {}) {
  variant += 1;
  const bytes = options.bytes ?? `mindmap attachment ${variant}`;
  const form = new FormData();
  form.set("file", new File([bytes], `file-${variant}.txt`, { type: "text/plain" }));
  const query = options.workspaceId ? `?workspaceId=${options.workspaceId}` : "";
  const response = await app.request(`/api/files/upload${query}`, {
    method: "POST", headers: { "X-User-Id": options.userId ?? OWNER }, body: form,
  });
  assert.ok(response.ok, await response.clone().text());
  return { ...(await response.json() as { id: string; filename: string }), bytes };
}

async function uploadToNote(noteId: string, userId = OWNER) {
  variant += 1;
  const bytes = `note attachment ${variant}`;
  const form = new FormData();
  form.set("noteId", noteId);
  form.set("file", new File([bytes], `note-${variant}.txt`, { type: "text/plain" }));
  const file = await json(app.request("/api/attachments", {
    method: "POST", headers: { "X-User-Id": userId }, body: form,
  }), 201);
  return { id: file.id as string, bytes };
}

function attached(id: string) {
  return [{ id, name: "合同.txt", mimeType: "text/plain", size: 10 }];
}

function treeData(id: string) {
  return { root: { id: "root", text: "导图", children: [{ id: "a", text: "主题", attachments: attached(id), children: [] }] } };
}

function flowData(id: string) {
  return {
    kind: "flowchart",
    root: { id: "root", text: "流程", children: [] },
    flow: { version: 1, nodes: [{ id: "n", shape: "process", x: 0, y: 0, width: 140, height: 56, text: "投料", attachments: attached(id) }], edges: [] },
  };
}

async function createMap(data: unknown, options: { userId?: string; workspaceId?: string } = {}): Promise<string> {
  const query = options.workspaceId ? `?workspaceId=${options.workspaceId}` : "";
  return (await json(req(`/api/mindmaps${query}`, "POST", { title: "图", data: JSON.stringify(data) }, options.userId), 201)).id;
}

async function createNote(id: string, userId = OWNER, workspaceId: string | null = null) {
  const db = schema.getDb();
  db.prepare("INSERT INTO notebooks (id, userId, name, workspaceId) VALUES (?, ?, ?, ?)").run(`nb-${id}`, userId, `nb-${id}`, workspaceId);
  db.prepare("INSERT INTO notes (id, userId, notebookId, title, content, contentText, workspaceId) VALUES (?, ?, ?, ?, '{}', '', ?)")
    .run(id, userId, `nb-${id}`, id, workspaceId);
  return id;
}

function ageFile(id: string) {
  schema.getDb().prepare("UPDATE attachments SET createdAt = '2020-01-01 00:00:00' WHERE id = ?").run(id);
}

/** What a second device or the server sees: sync carries the row without its upload source. */
function forgetUploadSource(id: string) {
  schema.getDb().prepare("UPDATE attachments SET uploadSource = NULL WHERE id = ?").run(id);
}

async function open(signedUrl: string) {
  const url = new URL(signedUrl, "http://localhost");
  return app.request(`${url.pathname}${url.search}`);
}

async function attach(fileId: string, mindmapId: string, userId = OWNER) {
  return req(`/api/files/${fileId}/prepare-insert`, "POST", { mindmapId }, userId);
}

async function assertBlocked(fileId: string) {
  const single = await json(req(`/api/files/${fileId}`, "DELETE"), 409);
  assert.equal(single.code, "FILE_IN_USE");
  assert.match(single.error, /脑图或流程图/);
  const batch = await json(req("/api/files/batch-delete", "POST", { ids: [fileId] }));
  assert.equal(batch.failed[0].code, "FILE_IN_USE");
  assert.ok(schema.getDb().prepare("SELECT 1 FROM attachments WHERE id = ? AND trashedAt IS NULL").get(fileId));
}

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap");
  schema = await import("../src/db/schema");
  const [{ default: files }, attachments, { default: dataFile }, { default: mindmaps }, { default: knowledgeTree }, { default: notes }, { wrapKnowledgeRoute }] = await Promise.all([
    import("../src/routes/files"),
    import("../src/routes/attachments"),
    import("../src/routes/data-file"),
    import("../src/routes/mindmaps"),
    import("../src/routes/knowledge-tree"),
    import("../src/routes/notes"),
    import("../src/runtime/knowledge-tree"),
  ]);
  app = new Hono();
  app.get("/api/attachments/:id", attachments.handleDownloadAttachment);
  app.route("/api/files", wrapKnowledgeRoute("/api/files", files));
  app.route("/api/attachments", attachments.default);
  app.route("/api/data-file", dataFile);
  app.route("/api/mindmaps", mindmaps);
  app.route("/api/knowledge-tree", knowledgeTree);
  app.route("/api/notes", notes);

  const db = schema.getDb();
  for (const id of [OWNER, EDITOR, VIEWER, OUTSIDER]) {
    db.prepare("INSERT INTO users (id, username, passwordHash, role) VALUES (?, ?, 'hash', ?)").run(id, id, id === OWNER ? "admin" : "user");
  }
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, '团队', ?)").run(TEAM, OWNER);
  for (const [userId, role] of [[OWNER, "owner"], [EDITOR, "editor"], [VIEWER, "viewer"]]) {
    db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, ?)").run(TEAM, userId, role);
  }
});

test.after(() => { schema?.closeDb(); fs.rmSync(directory, { recursive: true, force: true }); });

for (const [label, data] of [["mind map", treeData], ["flowchart", flowData]] as const) {
  test(`a file used by a ${label} node cannot be deleted until the reference is gone`, async () => {
    const file = await upload();
    const map = await createMap(data(file.id));
    await assertBlocked(file.id);

    await json(req(`/api/mindmaps/${map}`, "PUT", { data: JSON.stringify({ ...data(file.id), ...data("gone") }) }));
    await json(req(`/api/files/${file.id}`, "DELETE"));
    assert.ok((schema.getDb().prepare("SELECT trashedAt FROM attachments WHERE id = ?").get(file.id) as any).trashedAt);
  });
}

test("a diagram in the recycle bin still protects its files; deleting it for good releases them", async () => {
  const file = await upload();
  const map = await createMap(treeData(file.id));
  await json(req(`/api/mindmaps/${map}`, "DELETE"));
  assert.equal((await req(`/api/mindmaps/${map}`)).status, 404);
  await assertBlocked(file.id);

  await json(req(`/api/mindmaps/${map}/permanent`, "DELETE"));
  await json(req(`/api/files/${file.id}`, "DELETE"));
});

test("a file already in the file recycle bin cannot be purged while a diagram uses it", async () => {
  const file = await upload();
  await json(req(`/api/files/${file.id}`, "DELETE"));
  const map = await createMap(treeData(file.id));
  const purge = () => req("/api/files/trash/purge", "POST", { ids: [file.id], confirmation: "PERMANENTLY_DELETE" });
  assert.equal((await purge()).status, 409);
  assert.ok(schema.getDb().prepare("SELECT 1 FROM attachments WHERE id = ?").get(file.id));
  await json(req(`/api/mindmaps/${map}`, "PUT", { data: JSON.stringify(treeData("gone")) }));
  assert.equal((await purge()).status, 200);
});

async function listIds(query: string): Promise<string[]> {
  return (await json(req(`/api/files?pageSize=200&${query}`))).items.map((item: any) => item.id);
}

test("file lists and statistics count a diagram as a reference", async () => {
  const used = await upload();
  const unused = await upload();
  await createMap(flowData(used.id));
  for (const query of ["filter=myUploads&myUploadsRef=", "referenceState="]) {
    const referenced = await listIds(`${query}referenced`);
    const unreferenced = await listIds(`${query}unreferenced`);
    assert.ok(referenced.includes(used.id) && !referenced.includes(unused.id), query);
    assert.ok(unreferenced.includes(unused.id) && !unreferenced.includes(used.id), query);
  }
  const { myUploads } = await json(req("/api/files/stats"));
  assert.equal(myUploads.referenced, (await listIds("filter=myUploads&myUploadsRef=referenced")).length);
  assert.equal(myUploads.unreferenced, (await listIds("filter=myUploads&myUploadsRef=unreferenced")).length);

  // Two diagrams using one file count as two places.
  assert.equal((await listIds("referenceState=multiple")).includes(used.id), false);
  await createMap(treeData(used.id));
  assert.equal((await listIds("referenceState=multiple")).includes(used.id), true);
});

test("a diagram the caller cannot see never shows up as a reference", async () => {
  const file = await upload();
  await createMap(treeData(file.id), { userId: OUTSIDER });
  assert.ok((await listIds("filter=myUploads&myUploadsRef=unreferenced")).includes(file.id));
  assert.ok((await listIds("referenceState=unreferenced")).includes(file.id));
});

test("unused-file views and cleanups skip files used by a diagram", async () => {
  const { scanOrphanAttachments } = await import("../src/routes/attachments-core");
  const { getImmediateOrphanSummary } = await import("../src/runtime/file-orphan-visibility");
  const db = schema.getDb();
  const [used, unused] = [await upload(), await upload()];
  const map = await createMap(flowData(used.id));
  for (const file of [used, unused]) { ageFile(file.id); forgetUploadSource(file.id); }

  const unreferenced = await json(req("/api/files?filter=unreferenced&pageSize=200"));
  const ids = unreferenced.items.map((item: any) => item.id);
  assert.ok(ids.includes(unused.id) && !ids.includes(used.id));
  assert.equal(getImmediateOrphanSummary(db, { kind: "personal", workspaceId: null }, OWNER).count, unreferenced.total);
  const scanned = (await scanOrphanAttachments(24)).contentOrphans.map((row) => row.id);
  assert.ok(scanned.includes(unused.id) && !scanned.includes(used.id));

  const preview = await json(req("/api/data-file/cleanup-orphans?dryRun=1", "POST"));
  const cleaned = await json(req("/api/data-file/cleanup-orphans", "POST", { revision: preview.revision }));
  assert.equal(preview.contentOrphansRemoved, cleaned.contentOrphansRemoved);
  assert.ok(db.prepare("SELECT 1 FROM attachments WHERE id = ?").get(used.id), "the file in use must survive the cleanup");
  assert.equal(db.prepare("SELECT 1 FROM attachments WHERE id = ?").get(unused.id), undefined);

  await json(req(`/api/mindmaps/${map}`, "PUT", { data: JSON.stringify(flowData("gone")) }));
  assert.ok((await listIds("filter=unreferenced")).includes(used.id));
  assert.ok((await scanOrphanAttachments(24)).contentOrphans.some((row) => row.id === used.id));
});

test("attaching a file keeps its id when the file library owns it", async () => {
  const file = await upload();
  const map = await createMap(treeData("none"));
  const attachedFile = await json(attach(file.id, map));
  assert.equal(attachedFile.id, file.id);
  assert.ok(attachedFile.accessUrls[file.id]);
  // After a sync the source marker is gone, but the file still lives in the file library.
  forgetUploadSource(file.id);
  assert.equal((await json(attach(file.id, map))).id, file.id);
});

test("attaching a note's file makes one independent copy that outlives the note", async () => {
  const { permanentlyDeleteNote } = await import("../src/services/trash/noteTrashAdapter");
  const note = await createNote("source-note");
  const source = await uploadToNote(note);
  const map = await createMap(treeData("none"));
  const copy = await json(attach(source.id, map));
  assert.notEqual(copy.id, source.id);
  assert.equal((await json(attach(source.id, map))).id, copy.id, "the same file is copied only once");
  await json(req(`/api/mindmaps/${map}`, "PUT", { data: JSON.stringify(treeData(copy.id)) }));

  schema.getDb().prepare("UPDATE notes SET isTrashed = 1 WHERE id = ?").run(note);
  permanentlyDeleteNote(note, OWNER);
  assert.equal(schema.getDb().prepare("SELECT 1 FROM attachments WHERE id = ?").get(source.id), undefined);
  const opened = await open((await json(req(`/api/files/${copy.id}`))).accessUrls[copy.id]);
  assert.equal(opened.status, 200);
  assert.equal(await opened.text(), source.bytes);
  await assertBlocked(copy.id);
});

test("the note that stores library files cannot be purged while a diagram still uses one of them", async () => {
  const { permanentlyDeleteNote } = await import("../src/services/trash/noteTrashAdapter");
  const db = schema.getDb();
  const file = await upload({ userId: EDITOR });
  const map = await createMap(treeData(file.id), { userId: EDITOR });
  const { noteId } = db.prepare("SELECT noteId FROM attachments WHERE id = ?").get(file.id) as { noteId: string };
  db.prepare("UPDATE notes SET isTrashed = 1 WHERE id = ?").run(noteId);

  assert.throws(() => permanentlyDeleteNote(noteId, EDITOR), (error: any) => error.code === "FILE_IN_USE" && error.status === 409);
  assert.equal((await json(req("/api/notes/trash/empty", "DELETE", undefined, EDITOR), 409)).code, "FILE_IN_USE");
  assert.equal((await open((await json(req(`/api/files/${file.id}`, "GET", undefined, EDITOR))).accessUrls[file.id])).status, 200);

  await json(req(`/api/mindmaps/${map}`, "PUT", { data: JSON.stringify(treeData("gone")) }, EDITOR));
  permanentlyDeleteNote(noteId, EDITOR);
  assert.equal(db.prepare("SELECT 1 FROM attachments WHERE id = ?").get(file.id), undefined);
});

test("only people who can edit the diagram can attach files, and only files they can reach", async () => {
  const personalFile = await upload();
  const personalMap = await createMap(treeData("none"));
  const teamFile = await upload({ workspaceId: TEAM });
  const teamMap = await createMap(treeData("none"), { workspaceId: TEAM });

  assert.equal((await attach(personalFile.id, personalMap, OUTSIDER)).status, 403);
  assert.equal((await attach(teamFile.id, teamMap, VIEWER)).status, 403);
  assert.equal((await attach(teamFile.id, teamMap, EDITOR)).status, 403, "an editor cannot change someone else's diagram");
  assert.equal((await attach(teamFile.id, teamMap, OUTSIDER)).status, 403);
  assert.equal((await attach("missing", personalMap)).status, 404);
  assert.equal((await attach(personalFile.id, "missing")).status, 404);

  // Someone else's personal file and a file from another space never cross over.
  const foreign = await upload({ userId: EDITOR });
  assert.equal((await attach(foreign.id, personalMap)).status, 404);
  assert.equal((await json(attach(personalFile.id, teamMap), 409)).code, "FILE_SCOPE_MISMATCH");
  assert.equal((await json(attach(teamFile.id, personalMap), 409)).code, "FILE_SCOPE_MISMATCH");

  const trashedMap = await createMap(treeData("none"));
  await json(req(`/api/mindmaps/${trashedMap}`, "DELETE"));
  assert.equal((await attach(personalFile.id, trashedMap)).status, 404);
  await json(req(`/api/files/${personalFile.id}`, "DELETE"));
  assert.equal((await attach(personalFile.id, personalMap)).status, 404);
});

test("a file whose content has not arrived yet cannot be attached, and its details say so", async () => {
  const file = await upload();
  const map = await createMap(treeData("none"));
  assert.equal("contentPending" in await json(req(`/api/files/${file.id}`)), false);
  for (const pending of ["", `pending-sync:${file.id}`]) {
    schema.getDb().prepare("UPDATE attachments SET path = ? WHERE id = ?").run(pending, file.id);
    assert.equal((await json(attach(file.id, map), 409)).code, "ATTACHMENT_BLOB_NOT_READY");
    assert.equal((await json(req(`/api/files/${file.id}`))).contentPending, true);
  }
});

test("team members can open a diagram's files; outsiders and removed members cannot", async () => {
  const file = await upload({ workspaceId: TEAM });
  const map = await createMap(flowData(file.id), { workspaceId: TEAM });
  assert.equal((await json(attach(file.id, map))).id, file.id);
  let viewerUrl = "";
  for (const member of [OWNER, EDITOR, VIEWER]) {
    viewerUrl = (await json(req(`/api/files/${file.id}`, "GET", undefined, member))).accessUrls[file.id];
    const opened = await open(viewerUrl);
    assert.equal(opened.status, 200);
    assert.equal(await opened.text(), file.bytes);
  }
  assert.equal((await req(`/api/files/${file.id}`, "GET", undefined, OUTSIDER)).status, 404);
  assert.notEqual((await app.request(`/api/attachments/${file.id}`)).status, 200, "the bare address opens nothing");

  const db = schema.getDb();
  db.prepare("DELETE FROM workspace_members WHERE workspaceId = ? AND userId = ?").run(TEAM, VIEWER);
  assert.equal((await req(`/api/files/${file.id}`, "GET", undefined, VIEWER)).status, 404);
  assert.notEqual((await open(viewerUrl)).status, 200, "an address handed out earlier stops working");
  db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, 'viewer')").run(TEAM, VIEWER);
});

test("a diagram says when its space disables files, while synced team spaces allow node attachments", async () => {
  const db = schema.getDb();
  const file = await upload({ workspaceId: TEAM });
  const map = await createMap(treeData("none"), { workspaceId: TEAM });
  const personal = await createMap(treeData("none"));
  assert.equal("attachmentsUnavailable" in await json(req(`/api/mindmaps/${map}`)), false);

  db.prepare("UPDATE workspaces SET enabledFeatures = ? WHERE id = ?").run(JSON.stringify({ files: false }), TEAM);
  assert.equal((await json(req(`/api/mindmaps/${map}`))).attachmentsUnavailable, "FEATURE_DISABLED");
  // The editor replaces its copy with the save response, so saving must not lose the notice.
  assert.equal((await json(req(`/api/mindmaps/${map}`, "PUT", { title: "Renamed" }))).attachmentsUnavailable, "FEATURE_DISABLED");
  assert.equal((await json(attach(file.id, map), 403)).code, "FEATURE_DISABLED");
  db.prepare("UPDATE workspaces SET enabledFeatures = ? WHERE id = ?").run(JSON.stringify({}), TEAM);

  // Sync V2 now uploads team workspace attachment blobs, so synced team spaces allow attaching files
  // and register newly copied library files for upload.
  db.prepare("INSERT INTO sync_profiles (id, name, serverUrl, remoteUserId, enabled) VALUES ('p', 'p', 'https://example.test', ?, 1)").run(OWNER);
  db.prepare("INSERT INTO sync_workspace_scopes (profileId, scopeKey, workspaceId, canWrite) VALUES ('p', ?, ?, 1)").run(`workspace:${TEAM}`, TEAM);
  assert.equal("attachmentsUnavailable" in await json(req(`/api/mindmaps/${map}`)), false);
  assert.equal("attachmentsUnavailable" in await json(req(`/api/mindmaps/${personal}`)), false);
  assert.equal((await attach(file.id, map)).status, 200);

  const teamNote = await createNote("synced-team-note", OWNER, TEAM);
  const noteFile = await uploadToNote(teamNote);
  const copied = await json(attach(noteFile.id, map));
  assert.notEqual(copied.id, noteFile.id);
  const syncState = db.prepare("SELECT profileId, status, remoteOnly FROM attachment_sync_state WHERE attachmentId = ?")
    .get(copied.id) as { profileId: string; status: string; remoteOnly: number } | undefined;
  assert.deepEqual(syncState, { profileId: "p", status: "pending", remoteOnly: 0 });

  db.prepare("UPDATE sync_profiles SET enabled = 0 WHERE id = 'p'").run();
});

test("file details list referencing mind maps and flowcharts while respecting scope, trash, and locked folders", async () => {
  const { createKnowledgeChild } = await import("../src/services/knowledgeTree");
  const db = schema.getDb();
  const file = await upload();
  const mindmapId = await createMap(treeData(file.id));
  const flowId = await createMap(flowData(file.id));
  // Plain text mentioning the attachment id without attaching it must not produce a false reference.
  await createMap({ root: { id: "root", text: `mentions ${file.id}`, children: [] } });
  // Another user's diagram referencing the same id must never appear.
  await createMap(treeData(file.id), { userId: OUTSIDER });

  // A diagram inside a password-locked folder must stay hidden from file detail references.
  const lockedFolder = createKnowledgeChild({
    actorUserId: OWNER, workspaceId: null, parentId: null, nodeType: "folder", title: "保密脑图目录", db,
  });
  const lockedMap = createKnowledgeChild({
    actorUserId: OWNER, workspaceId: null, parentId: lockedFolder.id, nodeType: "mindmap", title: "保密脑图", db,
  });
  db.prepare("UPDATE mindmaps SET data = ? WHERE id = ?").run(JSON.stringify(treeData(file.id)), lockedMap.resourceId);
  db.prepare("INSERT INTO notebook_passwords (notebookId, passwordHash) VALUES (?, 'unused-hash')").run(lockedFolder.resourceId);

  let detail = await json(req(`/api/files/${file.id}`));
  assert.equal(detail.diagramReferences.length, 2);
  const byId = new Map<string, any>(detail.diagramReferences.map((item: any) => [item.id, item]));
  assert.deepEqual(byId.get(mindmapId)?.kind, "mindmap");
  assert.equal(byId.get(mindmapId)?.isTrashed, 0);
  assert.deepEqual(byId.get(flowId)?.kind, "flowchart");
  assert.equal(byId.get(flowId)?.isTrashed, 0);
  assert.equal(byId.has(lockedMap.resourceId), false);

  // Trashing a diagram keeps it visible as a trashed reference so users know why the file is still protected.
  await json(req(`/api/mindmaps/${flowId}`, "DELETE"));
  detail = await json(req(`/api/files/${file.id}`));
  const trashedFlow = detail.diagramReferences.find((item: any) => item.id === flowId);
  assert.equal(trashedFlow?.isTrashed, 1);

  await json(req(`/api/mindmaps/${flowId}/permanent`, "DELETE"));
  detail = await json(req(`/api/files/${file.id}`));
  assert.equal(detail.diagramReferences.some((item: any) => item.id === flowId), false);
});

test("a file used by a diagram in a locked folder stays out of AI processing", async () => {
  const { createKnowledgeChild } = await import("../src/services/knowledgeTree");
  const { readAssetDescription } = await import("../src/services/asset-ai");
  const db = schema.getDb();
  const file = await upload();
  const create = (parentId: string | null, nodeType: "folder" | "mindmap", title: string) => createKnowledgeChild({
    actorUserId: OWNER, workspaceId: null, parentId, nodeType, title, db,
  });
  const folder = create(null, "folder", "加密目录");
  const map = create(folder.id, "mindmap", "加密脑图");
  db.prepare("UPDATE mindmaps SET data = ? WHERE id = ?").run(JSON.stringify(treeData(file.id)), map.resourceId);
  assert.equal(readAssetDescription(file.id, OWNER, null).description, "");
  db.prepare("INSERT INTO notebook_passwords (notebookId, passwordHash) VALUES (?, 'unused-hash')").run(folder.resourceId);
  assert.throws(() => readAssetDescription(file.id, OWNER, null), (error: any) => error.code === "ASSET_AI_PROTECTED");
});

test("a notebook-restricted token cannot copy a file into a diagram", async () => {
  const { initApiTokensTable } = await import("../src/lib/api-tokens");
  const { enforceApiTokenAccess } = await import("../src/middleware/api-token-resource-scope");
  const db = schema.getDb();
  initApiTokensTable(db);
  const note = await createNote("token-note");
  const file = await uploadToNote(note);
  const map = await createMap(treeData("none"));
  db.prepare("INSERT INTO api_tokens (id, userId, name, tokenHash, scopes, resourceMode) VALUES ('token', ?, 'Agent', 'hash', '[]', 'restricted')").run(OWNER);
  db.prepare(`INSERT INTO api_token_resources (id, tokenId, resourceType, resourceId, permission, includeDescendants)
    VALUES ('grant', 'token', 'notebook', ?, 'write', 1)`).run(`nb-${note}`);
  const tokenApp = new Hono();
  tokenApp.use("*", async (c, next) => {
    for (const [name, value] of Object.entries({
      "X-Auth-Mode": "api-token", "X-Api-Token-Id": "token", "X-Api-Resource-Mode": "restricted",
      "X-Api-Scopes": "notes:read,notes:write,attachments:write", "X-User-Id": OWNER,
    })) c.req.raw.headers.set(name, value);
    return enforceApiTokenAccess(c, next);
  });
  tokenApp.all("*", (c) => app.fetch(c.req.raw));
  const call = (body: unknown) => tokenApp.request(`/api/files/${file.id}/prepare-insert`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const before = db.prepare("SELECT COUNT(*) AS count FROM attachments").get();
  assert.equal((await call({ noteId: note })).status, 200);
  assert.equal((await call({ mindmapId: map })).status, 403);
  assert.deepEqual(db.prepare("SELECT COUNT(*) AS count FROM attachments").get(), before);
});

async function publicPages(map: string): Promise<string[]> {
  const { collectSharedMindMapSnapshots } = await import("../src/services/sharedMindMapSnapshots");
  const { getPublishedKnowledgeResource } = await import("../src/services/notebookPublicationResources");
  const db = schema.getDb();
  db.prepare("INSERT OR IGNORE INTO notebooks (id, userId, name) VALUES ('public-root', ?, '公开目录')").run(OWNER);
  db.prepare("UPDATE knowledge_tree_nodes SET parentId = 'notebook:public-root' WHERE resourceType = 'mindmap' AND resourceId = ?").run(map);
  return [
    collectSharedMindMapSnapshots(db, {
      noteId: "embedding-note", content: `![[mindmap:${map}]]`, contentFormat: "markdown", noteOwnerId: OWNER, noteWorkspaceId: null,
    })[map].data,
    getPublishedKnowledgeResource(db, "public-root", `mindmap:${map}`)!.data!,
  ];
}

test("public pages show attachment names but never the ids that open them", async () => {
  for (const data of [treeData, flowData]) {
    const file = await upload();
    const map = await createMap(data(file.id));
    for (const payload of await publicPages(map)) {
      assert.equal(payload.includes(file.id), false);
      assert.ok(payload.includes('"attachments":[{"name":"合同.txt"}]'), payload);
      assert.deepEqual(JSON.parse(payload), JSON.parse(JSON.stringify(data(file.id)).replace(JSON.stringify(attached(file.id)), '[{"name":"合同.txt"}]')));
    }
    // Reading the diagram while signed in still returns everything.
    assert.ok((await json(req(`/api/mindmaps/${map}`))).data.includes(file.id));
  }
});

test("DCC-006: private image references stay out of public mind map snapshots", async () => {
  const file = await upload();
  const attachment = { id: file.id, name: "题图.png", mimeType: "image/png", size: 24, previewWidth: 240, noteKey: "example" };
  const root = {
    id: "root", text: "二次函数", children: [], note: "**顶点**\n![题图](#example)",
    textMarks: [{ start: 0, end: 2, highlight: true }], attachments: [attachment],
  };
  const map = await createMap({ root });
  for (const payload of await publicPages(map)) {
    assert.deepEqual(JSON.parse(payload).root.attachments, [{ name: "题图.png" }]);
    assert.ok(!payload.includes(file.id));
    assert.ok(!payload.includes("previewWidth"));
  }
  const owner = await json(req(`/api/mindmaps/${map}`));
  assert.deepEqual(JSON.parse(owner.data).root, root);
  await json(req(`/api/files/${file.id}`, "GET", undefined, OUTSIDER), 404);
});

test("public pages do not reveal which tasks were made from a map", async () => {
  const data = (task: object) => ({ root: { id: "root", text: "计划", ...task, children: [{ id: "a", text: "写着 \"taskId\" 的节点", ...task, children: [] }] } });
  const map = await createMap(data({ taskId: "9f0c2f3e-5f3c-4a52-9b0a-0d3f5a1c7b11" }));
  for (const payload of await publicPages(map)) assert.deepEqual(JSON.parse(payload), data({}));
  assert.ok((await json(req(`/api/mindmaps/${map}`))).data.includes("9f0c2f3e"));
});
