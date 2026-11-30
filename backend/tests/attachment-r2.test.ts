import assert from "node:assert/strict";
import { test } from "node:test";
import { setAttachmentR2Bucket } from "../src/services/attachment-r2";
import { classifyAttachmentStorageError, writeAttachmentObject } from "../src/services/attachment-storage";

test("DCC-003: an R2 write must complete before the attachment can be acknowledged", async (t) => {
  const bytes = Buffer.from("synthetic attachment");
  let finishWrite!: () => void;
  const pendingWrite = new Promise<void>((resolve) => { finishWrite = resolve; });
  let fail = true;
  setAttachmentR2Bucket({
    async put(key, value, options) {
      assert.equal(key, "attachments/2026/11/example.txt");
      assert.deepEqual(value, bytes);
      assert.equal(options?.httpMetadata?.contentType, "text/plain");
      if (fail) throw new Error("synthetic R2 failure");
      await pendingWrite;
    },
    async get() { return null; },
    async head() { return null; },
    async delete() {},
  });
  t.after(() => setAttachmentR2Bucket(null));

  const write = () => writeAttachmentObject("2026/11/example.txt", bytes, "text/plain");
  await assert.rejects(write(), (error: unknown) => {
    const failure = classifyAttachmentStorageError(error);
    assert.equal(failure.code, "ATTACHMENT_STORAGE_NOT_WRITABLE");
    assert.equal(failure.message, "R2 附件写入失败");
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
