import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import type { Hono } from "hono";
import type Database from "better-sqlite3";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-image-upload-handlers-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(tmp, "image-upload-handlers.db");
process.env.ELECTRON_USER_DATA = path.join(tmp, "data");

const OWNER = "iuh-owner";
const VIEWER = "iuh-viewer";
const OUTSIDER = "iuh-outsider";

let app: Hono;
let db: Database.Database;
let closeDb: () => void;
let service: any;
let mockServer: http.Server;
let mockPort = 0;

interface CapturedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

const capturedRequests: CapturedRequest[] = [];

const DIY_PLUGIN_ID = "diy-test.image-host";
const RESTRICTED_PLUGIN_ID = "diy-test.no-local-http";
const BAD_RESULT_PLUGIN_ID = "diy-test.bad-result";
const UNGRANTED_PLUGIN_ID = "diy-test.ungranted";

function baseManifest(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `Image Host (${id})`,
    description: "DIY image upload test plugin",
    version: "1.0.0",
    apiVersion: 2,
    publisher: "diy-test",
    engines: { nowen: ">=1.6.0 <2.0.0" },
    categories: ["media"],
    repository: "https://github.com/cropflre/nowen-note",
    license: "MIT",
    runtime: "sandbox-js",
    main: "index.js",
    permissions: ["external:fetch", "secrets:use"],
    permissionConfig: {
      allowAnyHost: true,
      allowLocalHttp: true,
    },
    connections: [
      { id: "host-token", name: "Host Token", type: "bearer" },
    ],
    actions: [
      { id: "upload-multipart", name: "Upload Multipart", input: {} },
      { id: "upload-raw", name: "Upload Raw", input: {} },
    ],
    contributes: {
      settings: [
        { key: "endpoint", title: "Endpoint", type: "string", default: "" },
        { key: "album", title: "Album", type: "string", default: "default" },
      ],
      imageUploadHandlers: [
        {
          id: "multipart",
          label: "Multipart 图床",
          action: "upload-multipart",
          acceptMimeTypes: ["image/*"],
          maxFileBytes: 5 * 1024 * 1024,
        },
        {
          id: "raw-put",
          label: "Binary PUT 图床",
          action: "upload-raw",
          acceptMimeTypes: ["image/png", "image/jpeg"],
          maxFileBytes: 1024 * 1024,
        },
      ],
    },
    ...extra,
  };
}

const diyPluginSource = `globalThis.__nowenPluginModule = {
  actions: {
    async "upload-multipart"({ input, nowen }) {
      const endpoint = (input.settings && input.settings.endpoint) || "";
      const album = (input.settings && input.settings.album) || "default";
      const response = await nowen.external.fetch({
        url: endpoint + "/multipart",
        method: "POST",
        connection: "host-token",
        headers: { "X-Custom-Source": input.source || "unknown" },
        multipartFile: {
          handle: input.uploadHandle,
          fieldName: "image",
          filename: input.filename,
          contentType: input.mimeType,
          extraFields: { album, sha256: input.sha256, noteId: input.noteId },
        },
      });
      if (!response.ok) throw new Error("upstream status " + response.status);
      const parsed = JSON.parse(response.body);
      return { url: parsed.url, filename: input.filename, alt: "uploaded:" + album };
    },
    async "upload-raw"({ input, nowen }) {
      const endpoint = (input.settings && input.settings.endpoint) || "";
      const response = await nowen.external.fetch({
        url: endpoint + "/raw/" + encodeURIComponent(input.filename),
        method: "PUT",
        binaryBodyHandle: input.uploadHandle,
      });
      if (!response.ok) throw new Error("upstream status " + response.status);
      const parsed = JSON.parse(response.body);
      return { url: parsed.url, filename: input.filename };
    },
  },
};`;

const badResultSource = `globalThis.__nowenPluginModule = {
  actions: {
    "js-url": () => ({ url: "javascript:alert(1)" }),
    "data-url": () => ({ url: "data:image/png;base64,AAAA" }),
    "missing-url": () => ({ ok: true }),
    "fail-flag": () => ({ success: false, error: "quota exceeded" }),
  },
};`;

async function installPlugin(manifest: Record<string, any>, source: string, grantAndEnable = true) {
  const zip = new JSZip();
  zip.file("manifest.json", JSON.stringify(manifest));
  zip.file("index.js", source);
  await service.install(await zip.generateAsync({ type: "nodebuffer" }), OWNER);
  if (grantAndEnable) {
    service.grantPermissions(manifest.id, manifest.permissions, OWNER);
    await service.enable(manifest.id);
  }
}

async function uploadViaRoute(
  pluginId: string,
  handlerId: string,
  options: {
    user?: string;
    noteId?: string;
    filename?: string;
    mimeType?: string;
    bytes?: Buffer;
    source?: string;
  } = {},
) {
  const form = new FormData();
  const bytes = options.bytes ?? Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const filename = options.filename ?? "demo.png";
  const mimeType = options.mimeType ?? "image/png";
  form.append("file", new File([bytes], filename, { type: mimeType }), filename);
  form.append("filename", filename);
  if (options.noteId !== undefined) form.append("noteId", options.noteId);
  if (options.source !== undefined) form.append("source", options.source);
  const response = await app.request(`/plugins/${pluginId}/image-upload-handlers/${handlerId}/run`, {
    method: "POST",
    headers: { "X-User-Id": options.user ?? OWNER },
    body: form,
  });
  return { status: response.status, json: await response.json() as any };
}

test.before(async () => {
  mockServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      capturedRequests.push({
        method: req.method || "GET",
        url: req.url || "/",
        headers: req.headers,
        body,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      const returnedUrl = req.url?.startsWith("/raw/")
        ? `https://cdn.example.test${req.url}`
        : `http://127.0.0.1:${mockPort}/img/uploaded-${capturedRequests.length}.png`;
      res.end(JSON.stringify({ url: returnedUrl }));
    });
  });
  await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
  const address = mockServer.address();
  mockPort = typeof address === "object" && address ? address.port : 0;

  const [{ Hono }, schema, { default: router }, { getPluginService }] = await Promise.all([
    import("hono"),
    import("../src/db/schema"),
    import("../src/routes/plugins"),
    import("../src/plugins/pluginService"),
  ]);
  db = schema.getDb();
  closeDb = schema.closeDb;
  service = getPluginService();

  db.prepare("INSERT INTO users (id, username, passwordHash, role) VALUES (?, ?, ?, 'admin')").run(OWNER, OWNER, "hash");
  for (const id of [VIEWER, OUTSIDER]) {
    db.prepare("INSERT INTO users (id, username, passwordHash, role) VALUES (?, ?, ?, 'user')").run(id, id, "hash");
  }
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES ('iuh-ws', 'Shared', ?)").run(OWNER);
  db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES ('iuh-ws', ?, 'owner'), ('iuh-ws', ?, 'viewer')").run(OWNER, VIEWER);
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES ('iuh-book', ?, 'Personal'), ('iuh-secret-book', ?, 'Secret')").run(OWNER, OWNER);
  db.prepare("INSERT INTO notebooks (id, userId, name, workspaceId) VALUES ('iuh-ws-book', ?, 'Team', 'iuh-ws')").run(OWNER);
  db.prepare("INSERT INTO notebook_passwords (notebookId, passwordHash) VALUES ('iuh-secret-book', 'hash')").run();

  const note = db.prepare(`INSERT INTO notes (id, userId, notebookId, workspaceId, title, content, contentText, contentFormat, isLocked, isTrashed)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  note.run("iuh-note", OWNER, "iuh-book", null, "Personal", "body", "body", "markdown", 0, 0);
  note.run("iuh-ws-note", OWNER, "iuh-ws-book", "iuh-ws", "Team", "body", "body", "markdown", 0, 0);
  note.run("iuh-locked", OWNER, "iuh-book", null, "Locked", "body", "body", "markdown", 1, 0);
  const envelope = JSON.parse(fs.readFileSync(path.join(root, "frontend/src/lib/encryptedNotes/__tests__/fixtures/envelope-v1.json"), "utf8")).envelope;
  note.run("iuh-encrypted", OWNER, "iuh-book", null, "Encrypted", JSON.stringify(envelope), "", "encrypted-note-v1", 0, 0);
  note.run("iuh-secret", OWNER, "iuh-secret-book", null, "Password", "body", "body", "markdown", 0, 0);
  note.run("iuh-trashed", OWNER, "iuh-book", null, "Trashed", "body", "body", "markdown", 0, 1);

  await installPlugin(baseManifest(DIY_PLUGIN_ID), diyPluginSource, true);
  service.setSettings(DIY_PLUGIN_ID, OWNER, { endpoint: `http://127.0.0.1:${mockPort}`, album: "blog" });
  service.secrets.set(DIY_PLUGIN_ID, OWNER, "host-token", "secret-bearer-token-xyz");

  await installPlugin(
    baseManifest(RESTRICTED_PLUGIN_ID, {
      permissionConfig: { externalFetchHosts: [`127.0.0.1:${mockPort}`] },
    }),
    diyPluginSource,
    true,
  );
  service.setSettings(RESTRICTED_PLUGIN_ID, OWNER, { endpoint: `http://127.0.0.1:${mockPort}`, album: "blocked" });
  service.secrets.set(RESTRICTED_PLUGIN_ID, OWNER, "host-token", "secret-bearer-token-xyz");

  await installPlugin(
    baseManifest(BAD_RESULT_PLUGIN_ID, {
      permissions: [],
      permissionConfig: undefined,
      connections: undefined,
      actions: [
        { id: "js-url", name: "JS URL", input: {} },
        { id: "data-url", name: "Data URL", input: {} },
        { id: "missing-url", name: "Missing URL", input: {} },
        { id: "fail-flag", name: "Fail Flag", input: {} },
      ],
      contributes: {
        imageUploadHandlers: [
          { id: "js-url", label: "JS URL", action: "js-url" },
          { id: "data-url", label: "Data URL", action: "data-url" },
          { id: "missing-url", label: "Missing URL", action: "missing-url" },
          { id: "fail-flag", label: "Fail Flag", action: "fail-flag" },
        ],
      },
    }),
    badResultSource,
    true,
  );

  await installPlugin(baseManifest(UNGRANTED_PLUGIN_ID), diyPluginSource, false);

  app = new Hono();
  app.route("/plugins", router);
});

test.after(async () => {
  for (const id of [DIY_PLUGIN_ID, RESTRICTED_PLUGIN_ID, BAD_RESULT_PLUGIN_ID, UNGRANTED_PLUGIN_ID]) {
    await service.executions.shutdown(id).catch(() => undefined);
  }
  await new Promise<void>((resolve) => {
    mockServer.closeAllConnections?.();
    mockServer.close(() => resolve());
  });
  closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("manifest validation accepts imageUploadHandlers + allowLocalHttp/allowAnyHost and rejects invalid declarations", async () => {
  const { parsePluginManifest } = await import("../src/plugins/manifest");
  const valid = parsePluginManifest(baseManifest("diy-test.valid-check"));
  assert.equal(valid.apiVersion, 2);
  assert.equal((valid as any).contributes.imageUploadHandlers.length, 2);

  // Missing action
  assert.throws(() => parsePluginManifest(baseManifest("diy-test.missing-action", {
    contributes: {
      imageUploadHandlers: [{ id: "h1", label: "Missing", action: "does-not-exist" }],
    },
  })), /Action 不存在/);

  // Duplicate handler id
  assert.throws(() => parsePluginManifest(baseManifest("diy-test.dup-id", {
    contributes: {
      imageUploadHandlers: [
        { id: "same", label: "A", action: "upload-multipart" },
        { id: "same", label: "B", action: "upload-raw" },
      ],
    },
  })), /不能重复/);

  // Background action rejected
  assert.throws(() => parsePluginManifest(baseManifest("diy-test.bg-action", {
    actions: [{ id: "bg", name: "BG", execution: "background", input: {} }],
    contributes: {
      imageUploadHandlers: [{ id: "h1", label: "BG", action: "bg" }],
    },
  })), /不能引用后台 Action/);

  // Unsupported required input rejected
  assert.throws(() => parsePluginManifest(baseManifest("diy-test.bad-input", {
    actions: [{ id: "need-extra", name: "Extra", input: { customRequired: { type: "string", required: true } } }],
    contributes: {
      imageUploadHandlers: [{ id: "h1", label: "Extra", action: "need-extra" }],
    },
  })), /Host 无法提供的必填输入/);

  // File size cap > 50MB rejected
  assert.throws(() => parsePluginManifest(baseManifest("diy-test.huge-cap", {
    contributes: {
      imageUploadHandlers: [{ id: "h1", label: "Huge", action: "upload-multipart", maxFileBytes: 60 * 1024 * 1024 }],
    },
  })));
});

test("end-to-end multipartFile upload injects connection bearer token, extraFields, and releases staged upload", async () => {
  capturedRequests.length = 0;
  const payloadBytes = Buffer.from("fake-png-binary-content-1234567890", "utf8");
  const { status, json } = await uploadViaRoute(DIY_PLUGIN_ID, "multipart", {
    noteId: "iuh-note",
    filename: "shot.png",
    mimeType: "image/png",
    bytes: payloadBytes,
    source: "paste",
  });
  assert.equal(status, 200);
  assert.equal(json.success, true);
  assert.match(json.url, new RegExp(`^http://127\\.0\\.0\\.1:${mockPort}/img/uploaded-\\d+\\.png$`));
  assert.equal(json.filename, "shot.png");
  assert.equal(json.alt, "uploaded:blog");
  assert.equal(capturedRequests.length, 1);

  const upstream = capturedRequests[0];
  assert.equal(upstream.method, "POST");
  assert.equal(upstream.url, "/multipart");
  assert.equal(upstream.headers.authorization, "Bearer secret-bearer-token-xyz");
  assert.equal(upstream.headers["x-custom-source"], "paste");
  assert.match(String(upstream.headers["content-type"]), /^multipart\/form-data; boundary=/);
  const bodyText = upstream.body.toString("utf8");
  assert.ok(bodyText.includes('name="album"\r\n\r\nblog'));
  assert.ok(bodyText.includes('name="noteId"\r\n\r\niuh-note'));
  assert.ok(bodyText.includes('name="image"; filename="shot.png"'));
  assert.ok(bodyText.includes("fake-png-binary-content-1234567890"));

  // Confirm persistLogs: false -> execution logs never persist image bytes, secrets, or console logs
  const execRows = db.prepare("SELECT logTail, errorMessage FROM plugin_executions WHERE pluginId = ?").all(DIY_PLUGIN_ID) as Array<{ logTail: string | null; errorMessage: string | null }>;
  assert.ok(execRows.length >= 1);
  for (const row of execRows) {
    assert.equal(row.logTail || "[]", "[]");
    assert.ok(!(row.errorMessage || "").includes("secret-bearer-token-xyz"));
    assert.ok(!(row.errorMessage || "").includes("fake-png-binary-content"));
  }
});

test("end-to-end binaryBodyHandle raw PUT upload sends exact binary bytes", async () => {
  capturedRequests.length = 0;
  const rawBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xde, 0xad, 0xbe, 0xef]);
  const { status, json } = await uploadViaRoute(DIY_PLUGIN_ID, "raw-put", {
    noteId: "iuh-note",
    filename: "raw-demo.png",
    mimeType: "image/png",
    bytes: rawBytes,
  });
  assert.equal(status, 200);
  assert.equal(json.success, true);
  assert.equal(json.url, "https://cdn.example.test/raw/raw-demo.png");
  assert.equal(capturedRequests.length, 1);
  assert.equal(capturedRequests[0].method, "PUT");
  assert.equal(capturedRequests[0].headers["content-type"], "image/png");
  assert.deepEqual(capturedRequests[0].body, rawBytes);
});

test("staged upload handle cannot be read across plugins or after release", async () => {
  const { stagePluginUpload, readStagedPluginUpload, releaseStagedPluginUpload } = await import("../src/plugins/uploadStaging");
  const staged = stagePluginUpload({
    pluginId: DIY_PLUGIN_ID,
    userId: OWNER,
    buffer: Buffer.from("secret-img"),
    filename: "a.png",
    mimeType: "image/png",
  });
  assert.throws(() => readStagedPluginUpload(staged.handle, RESTRICTED_PLUGIN_ID, OWNER), (error: any) => error.code === "INVALID_ARGUMENT");
  assert.throws(() => readStagedPluginUpload(staged.handle, DIY_PLUGIN_ID, OUTSIDER), (error: any) => error.code === "INVALID_ARGUMENT");
  assert.equal(readStagedPluginUpload(staged.handle, DIY_PLUGIN_ID, OWNER).buffer.toString(), "secret-img");
  releaseStagedPluginUpload(staged.handle);
  assert.throws(() => readStagedPluginUpload(staged.handle, DIY_PLUGIN_ID, OWNER), (error: any) => error.code === "INVALID_ARGUMENT");
});

test("allowLocalHttp defaults to false and still blocks http://127.0.0.1", async () => {
  capturedRequests.length = 0;
  const { status, json } = await uploadViaRoute(RESTRICTED_PLUGIN_ID, "multipart", {
    noteId: "iuh-note",
  });
  assert.notEqual(status, 200);
  assert.equal(json.success, false);
  assert.equal(capturedRequests.length, 0);
});

test("denies unauthorized users, readonly viewers, trashed/locked/encrypted/password notes, ungranted plugins, and bad MIME", async () => {
  capturedRequests.length = 0;

  // Outsider & readonly viewer cannot upload to someone else's or readonly note
  const outsider = await uploadViaRoute(DIY_PLUGIN_ID, "multipart", { user: OUTSIDER, noteId: "iuh-note" });
  assert.equal(outsider.status, 403);
  assert.equal(outsider.json.code, "PLUGIN_IMAGE_UPLOAD_NOTE_FORBIDDEN");

  const viewer = await uploadViaRoute(DIY_PLUGIN_ID, "multipart", { user: VIEWER, noteId: "iuh-ws-note" });
  assert.equal(viewer.status, 403);
  assert.equal(viewer.json.code, "PLUGIN_IMAGE_UPLOAD_NOTE_FORBIDDEN");

  const trashed = await uploadViaRoute(DIY_PLUGIN_ID, "multipart", { noteId: "iuh-trashed" });
  assert.equal(trashed.status, 403);

  // Locked, encrypted, password-protected notes never leave to external image host plugins
  for (const noteId of ["iuh-locked", "iuh-encrypted", "iuh-secret"]) {
    const res = await uploadViaRoute(DIY_PLUGIN_ID, "multipart", { noteId });
    assert.equal(res.status, 403, `note ${noteId} must be rejected`);
    assert.equal(res.json.code, "PLUGIN_IMAGE_UPLOAD_NOTE_PROTECTED");
  }

  // Ungranted/quarantined plugin rejected
  const ungranted = await uploadViaRoute(UNGRANTED_PLUGIN_ID, "multipart", { noteId: "iuh-note" });
  assert.equal(ungranted.status, 404);

  // Unsupported MIME rejected
  const badMime = await uploadViaRoute(DIY_PLUGIN_ID, "raw-put", {
    noteId: "iuh-note",
    filename: "doc.pdf",
    mimeType: "application/pdf",
  });
  assert.equal(badMime.status, 400);
  assert.equal(badMime.json.code, "PLUGIN_IMAGE_UPLOAD_UNSUPPORTED_MIME");

  // Upstream server was never touched by any denied request
  assert.equal(capturedRequests.length, 0);
});

test("rejects unsafe or invalid returned URLs and explicit failure payloads", async () => {
  for (const handlerId of ["js-url", "data-url", "missing-url"]) {
    const res = await uploadViaRoute(BAD_RESULT_PLUGIN_ID, handlerId, { noteId: "iuh-note" });
    assert.equal(res.status, 422, `${handlerId} should fail with 422`);
    assert.equal(res.json.code, "PLUGIN_IMAGE_UPLOAD_INVALID_RESULT");
  }
  const failFlag = await uploadViaRoute(BAD_RESULT_PLUGIN_ID, "fail-flag", { noteId: "iuh-note" });
  assert.equal(failFlag.status, 502);
  assert.equal(failFlag.json.code, "PLUGIN_IMAGE_UPLOAD_FAILED");
  assert.match(failFlag.json.error, /quota exceeded/);
});

test("active image upload handler selection is per-user and resets cleanly", async () => {
  const initialRes = await app.request("/plugins/image-upload-handlers", {
    headers: { "X-User-Id": OWNER },
  });
  assert.equal(initialRes.status, 200);
  const initial = await initialRes.json() as any;
  assert.equal(initial.active, null);
  assert.ok(initial.handlers.some((h: any) => h.pluginId === DIY_PLUGIN_ID && h.handlerId === "multipart"));
  assert.ok(!initial.handlers.some((h: any) => h.pluginId === UNGRANTED_PLUGIN_ID));

  const setRes = await app.request("/plugins/image-upload-handlers/active", {
    method: "PUT",
    headers: { "X-User-Id": OWNER, "Content-Type": "application/json" },
    body: JSON.stringify({ pluginId: DIY_PLUGIN_ID, handlerId: "multipart" }),
  });
  assert.equal(setRes.status, 200);
  assert.deepEqual((await setRes.json() as any).active, { pluginId: DIY_PLUGIN_ID, handlerId: "multipart" });

  // Isolated per user: OUTSIDER still sees null
  const otherRes = await app.request("/plugins/image-upload-handlers", {
    headers: { "X-User-Id": OUTSIDER },
  });
  assert.equal((await otherRes.json() as any).active, null);

  // Unknown handler rejected
  const invalidSet = await app.request("/plugins/image-upload-handlers/active", {
    method: "PUT",
    headers: { "X-User-Id": OWNER, "Content-Type": "application/json" },
    body: JSON.stringify({ pluginId: UNGRANTED_PLUGIN_ID, handlerId: "multipart" }),
  });
  assert.equal(invalidSet.status, 404);

  // Reset to built-in attachment storage
  const clearRes = await app.request("/plugins/image-upload-handlers/active", {
    method: "PUT",
    headers: { "X-User-Id": OWNER, "Content-Type": "application/json" },
    body: JSON.stringify({ pluginId: null }),
  });
  assert.equal(clearRes.status, 200);
  assert.equal((await clearRes.json() as any).active, null);
});
