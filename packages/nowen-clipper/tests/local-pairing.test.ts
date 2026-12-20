import assert from "node:assert/strict";
import test from "node:test";
import { createHash, createHmac } from "node:crypto";
import { importNote, listNotebooks, listWorkspaces, ping } from "../src/lib/api";
import { pairDesktop } from "../src/lib/localChannel";
import { getConfig, isConfigured, selectDesktop, setConfig } from "../src/lib/storage";

const grant = { userId: "local", credentialId: "a".repeat(16), token: "nwclip_" + "b".repeat(43), port: 57892 };
function storage() {
  const store = () => {
    const data: Record<string, unknown> = {};
    return {
      data,
      async get(key: string) {
        return { [key]: data[key] };
      },
      async set(items: object) {
        Object.assign(data, structuredClone(items));
      },
    };
  };
  const sync = store(),
    local = store();
  globalThis.chrome = { storage: { sync, local } } as unknown as typeof chrome;
  return sync.data;
}

test("local credential stays in this browser and server configuration stays separate", async () => {
  const sync = storage();
  await setConfig({ serverUrl: "https://example.test", username: "a", token: "remote" });
  const local = await selectDesktop(grant);
  assert.equal(isConfigured(local), true);
  assert.equal(local.token, "");
  await setConfig({ defaultNotebook: "test" });
  assert.equal(JSON.stringify(sync).includes(grant.token), false);
  assert.equal((await getConfig()).localGrant?.token, grant.token);
  const remote = await selectDesktop(null);
  assert.equal(remote.token, "remote");
  assert.equal(remote.serverUrl, "https://example.test");
});

test("pairing requires explicit action and accepts only loopback addresses", async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push(String(url));
    assert.equal(init?.redirect, "error");
    return Response.json(String(url).endsWith("/discover") ? { service: "nowen-clipper-v1" } : grant);
  });
  await assert.rejects(pairDesktop("123456", "http://127.0.0.1.evil.test:57892"));
  assert.equal(calls.length, 0);
  assert.equal((await pairDesktop("123456", "http://127.0.0.1:58230")).port, 58230);
  assert.deepEqual(
    calls.map((url) => new URL(url).pathname),
    ["/api/local/clipper/discover", "/api/local/clipper/connect"],
  );
});

test("changed port after restart requires instance proof before sending the clip or credential", async (t) => {
  storage();
  const cfg = await selectDesktop(grant);
  let port = "57892",
    revoked = false;
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/discover")) {
      assert.equal(new Headers(init?.headers).has("Authorization"), false);
      assert.equal(String(init?.body).includes("private note"), false);
      const { nonce } = JSON.parse(String(init?.body));
      const key = createHash("sha256").update(grant.token).digest();
      const proof = createHmac("sha256", key)
        .update(nonce + "@127.0.0.1:" + port)
        .digest("hex");
      return Response.json({ service: "nowen-clipper-v1", proof, revoked }, { status: revoked ? 401 : 200 });
    }
    assert.equal(url.port, port);
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer " + grant.token);
    assert.equal(init?.redirect, "error");
    sent.push(url.pathname);
    return Response.json({ id: "local", items: [], notes: [{ id: "note" }] });
  });
  assert.equal((await ping(cfg)).id, "local");
  port = "57894";
  assert.deepEqual(await listWorkspaces(cfg), []);
  assert.deepEqual(await listNotebooks(cfg), []);
  const note = { title: "title", content: "private note", contentText: "" };
  await assert.rejects(importNote(cfg, { ...note, workspaceId: "another" }));
  assert.equal((await importNote(cfg, note)).notes[0].id, "note");
  revoked = true;
  await assert.rejects(importNote(cfg, note), /授权已失效/);
  assert.deepEqual(sent, ["/api/local/clipper/ping", "/api/local/clipper/notebooks", "/api/local/clipper/clip"]);
});
