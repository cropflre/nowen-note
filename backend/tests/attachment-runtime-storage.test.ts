import assert from "node:assert/strict";
import { test } from "node:test";
import { setRuntimeAttachmentStorage } from "../src/services/attachment-runtime-storage";
import { classifyAttachmentStorageError, writeAttachmentObject } from "../src/services/attachment-storage";

test("DCC-003: a runtime storage write must complete before the attachment can be acknowledged", async (t) => {
  const bytes = Buffer.from("synthetic attachment");
  let finishWrite!: () => void;
  const pendingWrite = new Promise<void>((resolve) => { finishWrite = resolve; });
  let fail = true;
  setRuntimeAttachmentStorage({
    async put(key, value) {
      assert.equal(key, "2026/11/example.txt");
      assert.deepEqual(value, bytes);
      if (fail) throw new Error("synthetic attachment storage failure");
      await pendingWrite;
    },
    async get() { return null; },
    async size() { return null; },
    async delete() {},
  });
  t.after(() => setRuntimeAttachmentStorage(null));

  const write = () => writeAttachmentObject("2026/11/example.txt", bytes, "text/plain");
  await assert.rejects(write(), (error: unknown) => {
    const failure = classifyAttachmentStorageError(error);
    assert.equal(failure.code, "ATTACHMENT_STORAGE_NOT_WRITABLE");
    assert.equal(failure.message, "Cloudflare 附件存储暂不可写");
    return true;
  });

  fail = false;
  let acknowledged = false;
  const successfulWrite = write().then(() => { acknowledged = true; });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(acknowledged, false);
  finishWrite();
  await successfulWrite;
  assert.equal(acknowledged, true);
});
