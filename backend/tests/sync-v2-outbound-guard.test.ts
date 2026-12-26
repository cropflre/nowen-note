import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { SyncBlobClient } from "../src/sync/blob";
import { exchangeRemoteRefreshToken } from "../src/sync/credentials";
import { isRetryableSyncError, type SyncError } from "../src/sync/errors";
import { SyncRemoteClient } from "../src/sync/remote";
import { parseServerUrl } from "../src/sync/serverRequest";

async function listen(handler: http.RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

test("DCC-006: 服务器地址只接受完整的 http(s) 地址，局域网和本机地址照常可用", () => {
  for (const [input, expected] of [
    ["http://192.168.1.10:3001", "http://192.168.1.10:3001"],
    [" http://NAS.local:3001/ ", "http://NAS.local:3001"],
    ["http://127.0.0.1:3001", "http://127.0.0.1:3001"],
    ["http://[fd00::10]:3001", "http://[fd00::10]:3001"],
    ["https://note.example.test/nowen//", "https://note.example.test/nowen"],
  ]) assert.equal(parseServerUrl(input), expected);

  for (const input of [
    undefined, 42, "", "nas.local:3001", "http:nas.local", "http://", "http:///nas.local", "http://nas local",
    "file:///etc/hosts", "ftp://nas.local", "javascript:alert(1)", "http://user:password@nas.local", "http://user@nas.local",
    "http://nas.local/?next=1", "http://nas.local/#x", "http://nas.local\\@other.test", "http://nas.local:99999",
  ]) assert.throws(() => parseServerUrl(input), { code: "INVALID_PAYLOAD" }, String(input));
});

test("DCC-003 / DCC-006: 同步、附件和续期请求都不跟随跳转，待上传内容留在本机等待重试", async () => {
  const leaked: string[] = [];
  const target = await listen((req, res) => { leaked.push(`${req.method} ${req.url}`); req.resume(); res.end("{}"); });
  let status = 307;
  let received = 0;
  const hop = await listen((req, res) => {
    received += 1;
    req.resume();
    res.writeHead(status, { Location: `${target.origin}${req.url}` }).end();
  });
  try {
    const credential = { serverUrl: hop.origin, token: "access-token" };
    const remote = new SyncRemoteClient(credential);
    const blob = new SyncBlobClient({ serverUrl: hop.origin, credential });
    const requests: Array<[string, () => Promise<unknown>]> = [
      ["拉取", () => remote.plan(0)],
      ["推送", () => remote.push("device", [{ mutationId: "m", entityType: "note", entityId: "n", operation: "upsert", payload: { content: "正文" } }])],
      ["附件探测", () => blob.exists("a")],
      ["附件上传", () => blob.upload("a", Buffer.from("附件"))],
      ["附件下载", () => blob.download("a")],
      ["凭据续期", () => exchangeRemoteRefreshToken(hop.origin, "refresh-token")],
    ];
    for (status of [301, 302, 303, 307, 308]) {
      for (const [name, send] of requests) {
        const before = received;
        await assert.rejects(send, (error: SyncError) => {
          assert.equal(isRetryableSyncError(error.code), true, `${name} ${status} 应保留待重试，实际 ${error.code}`);
          return true;
        });
        assert.equal(received - before, 1, `${name} ${status} 只应到达用户填写的服务器`);
      }
    }
    assert.deepEqual(leaked, [], "跳转目标不能收到任何请求");
  } finally {
    await Promise.all([hop.close(), target.close()]);
  }
});
