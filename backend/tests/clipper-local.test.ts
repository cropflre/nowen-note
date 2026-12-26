import assert from "node:assert/strict";
import test from "node:test";
import { ensureDevice } from "../src/sync/device";
import { createProfile, switchActiveProfile } from "../src/sync/profile";
import { getDb, closeDb } from "../src/db/schema";
import { createClipperRouters } from "../src/routes/clipper-local";
import {
  issueClipperCredential,
  revokeClipperCredential,
  verifyClipperCredential,
} from "../src/services/clipper-credential";

test("DCC-006: revocation is scoped to the owner", () => {
  const db = getDb();
  const grant = issueClipperCredential(db, "owner");
  revokeClipperCredential(db, grant.id, "other");
  assert.ok(verifyClipperCredential(db, grant.token));
});

test("DCC-002 / DCC-006: desktop approval, personal import, isolation and revocation", async (t) => {
  t.after(closeDb);
  const db = getDb();
  db.prepare("INSERT INTO users(id,username,passwordHash,role) VALUES ('local','desktop','unused','admin')").run();
  let requestId = "";
  const { channel, management } = createClipperRouters((id, message) => {
    assert.equal(id, "local");
    requestId = message.requestId;
  });
  const headers = {
    host: "127.0.0.1:57892",
    origin: "chrome-extension://" + "a".repeat(32),
    "Content-Type": "application/json",
  };
  const env = { incoming: { socket: { remoteAddress: "127.0.0.1", localPort: 57892 } } };
  const connect = (extra = {}) =>
    channel.request(
      "/connect",
      { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify({ code: "123456" }) },
      env,
    );
  const manage = (path: string, method: string, approve?: boolean, extra = {}) =>
    management.request(
      path,
      {
        method,
        headers: { ...headers, "X-User-Id": "local", ...extra },
        body: approve === undefined ? undefined : JSON.stringify({ approve }),
      },
      env,
    );
  assert.equal((await connect()).status, 403);
  process.env.ELECTRON_LOCAL_ACCOUNT_SECRET = "clipper-local-fixture-secret";
  t.after(() => {
    delete process.env.ELECTRON_LOCAL_ACCOUNT_SECRET;
  });
  for (const extra of [
    { origin: "https://example.com" },
    { host: "localhost.evil" },
    { "x-forwarded-for": "127.0.0.1" },
  ]) {
    assert.equal((await connect(extra)).status, 403);
  }
  const waitingRequest = async () => ((await (await manage("/pair", "GET")).json()) as any).request;
  const pair = async (approved: boolean) => {
    assert.equal(await waitingRequest(), null);
    const waiting = connect();
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(requestId);
    const path = "/pair/" + requestId;
    // The event is pushed once; a page that was not connected yet reads the same request here.
    const { expiresAt, ...request } = await waitingRequest();
    assert.deepEqual(request, { type: "clipper:pair", requestId, code: "123456", origin: headers.origin });
    assert.ok(expiresAt > Date.now() && expiresAt <= Date.now() + 60_000);
    for (const extra of [
      { "X-Auth-Mode": "api-token" },
      { "X-User-Id": "other" },
      { host: "localhost.evil" },
      { "x-forwarded-for": "127.0.0.1" },
    ]) {
      const refused = await manage("/pair", "GET", undefined, extra);
      assert.equal(refused.status, 403);
      assert.doesNotMatch(await refused.text(), /123456/);
    }
    assert.equal((await manage(path, "POST", true, { "X-Auth-Mode": "api-token" })).status, 403);
    assert.equal((await manage(path, "POST", true, { "X-User-Id": "other" })).status, 403);
    assert.equal((await manage(path, "POST", approved)).status, 200);
    assert.equal((await manage(path, "POST", true)).status, 404);
    assert.equal(await waitingRequest(), null);
    return waiting;
  };
  assert.equal((await pair(false)).status, 403);
  const grant = (await (await pair(true)).json()) as any;
  assert.match(grant.token, /^nwclip_/);
  const scoped = (path: string, body?: object) =>
    channel.request(
      path,
      {
        method: body ? "POST" : "GET",
        headers: { ...headers, Authorization: "Bearer " + grant.token, "X-User-Id": "other" },
        body: body && JSON.stringify(body),
      },
      env,
    );
  assert.equal((await scoped("/credentials")).status, 404);
  assert.equal((await scoped("/pair")).status, 404);
  assert.equal((await scoped("/clip", { workspaceId: "team", content: "x" })).status, 400);
  const profile = createProfile(db, { name: "test", serverUrl: "https://sync.test" });
  switchActiveProfile(db, profile.id);
  db.prepare(
    "UPDATE sync_profiles SET bootstrapStatus = 'ready', bootstrapReadyAt = datetime('now') WHERE id = ?",
  ).run(profile.id);
  ensureDevice(db, { profileId: profile.id, platform: "win32" });
  const saved = await scoped("/clip", {
    title: "Local",
    content: "test",
    contentFormat: "markdown",
    notebookName: "Clips",
    tags: ["clip"],
    pinned: true,
  });
  assert.equal(saved.status, 201);
  const { notes } = (await saved.json()) as any;
  assert.deepEqual(db.prepare("SELECT userId,content,workspaceId FROM notes WHERE id=?").get(notes[0].id), {
    userId: "local",
    content: "test",
    workspaceId: null,
  });
  assert.ok(
    db
      .prepare(
        "SELECT 1 FROM sync_outbox WHERE entityType='note' AND entityId=? AND profileId=? AND status='pending'",
      )
      .get(notes[0].id, profile.id),
  );
  assert.ok(
    db
      .prepare("SELECT 1 FROM notes JOIN note_tags ON note_tags.noteId = notes.id WHERE notes.id=? AND isPinned=1")
      .get(notes[0].id),
  );
  assert.equal((await scoped("/notebooks")).status, 200);
  const before = await scoped("/ping");
  assert.equal(before.status, 200);
  db.prepare("UPDATE users SET isDisabled=1 WHERE id='local'").run();
  assert.equal((await scoped("/ping")).status, 401);
  db.prepare("UPDATE users SET isDisabled=0 WHERE id='local'").run();
  closeDb();
  assert.ok(getDb().prepare("SELECT 1 FROM sync_outbox WHERE entityId = ?").get(notes[0].id));
  assert.equal((await scoped("/ping")).status, 200);
  const list = (await (await manage("/credentials", "GET")).json()) as any;
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].tokenHash, undefined);
  assert.equal((await manage("/credentials/" + grant.credentialId, "DELETE")).status, 200);
  assert.equal((await scoped("/clip", { content: "x" })).status, 401);
});
