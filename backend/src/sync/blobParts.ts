import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {
  getAttachmentsDir,
  getUploadMonthPath,
  readAttachmentRange,
  writeAttachmentObjectFromFile,
} from "../services/attachment-storage";
import { SyncError } from "./errors";

export const PART = 2 * 1024 * 1024;
const ttl = 24 * 60 * 60 * 1000;
const active = new Set<string>();
const directory = () =>
  path.join(path.dirname(getAttachmentsDir()), ".sync-parts-v1");
export const sha = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");
export const validPath = (key: string) =>
  !!key &&
  !path.isAbsolute(key) &&
  !key.split(/[\\/]/).some((s) => !s || s === "." || s === "..") &&
  !key.includes(":");
export type Transfer = { id: string; size: number; hash: string };
export function eligible(m: {
  size: number | null;
  hash: string | null;
}): m is Transfer {
  return (
    Number.isSafeInteger(m.size) &&
    m.size! >= 8 * 1024 * 1024 &&
    !!m.hash &&
    /^[0-9a-f]{64}$/.test(m.hash)
  );
}
export async function fileHash(file: string) {
  const hash = createHash("sha256");
  for await (const data of createReadStream(file)) hash.update(data);
  return hash.digest("hex");
}
export async function bounded(
  body: ReadableStream<Uint8Array> | null,
  expected: number,
) {
  if (!body) throw new SyncError("INVALID_PAYLOAD");
  const reader = body.getReader(),
    buffer = Buffer.alloc(expected);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > expected)
        throw new SyncError("INVALID_PAYLOAD");
      buffer.set(value, offset);
      offset += value.length;
    }
    if (offset !== expected) throw new SyncError("VALIDATION_FAILED");
    return buffer;
  } finally {
    await reader.cancel().catch(() => {});
  }
}
// One append-only prefix per identity. Uncommitted tails roll back to a part boundary on restart.
export async function withPrefix<T>(
  identity: unknown,
  size: number,
  run: (file: string, offset: number, id: string) => Promise<T>,
) {
  const id = sha(JSON.stringify(identity)),
    root = directory(),
    file = path.join(root, id + "." + size + ".part");
  if (active.has(file) || active.size >= 6) throw new SyncError("SERVER_ERROR");
  active.add(file);
  try {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const stat = await fs.lstat(file).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
      return null;
    });
    if (stat && !stat.isFile()) throw new SyncError("INVALID_PAYLOAD");
    let offset = stat?.size ?? 0;
    if (!stat || Date.now() - stat.mtimeMs > ttl) {
      if (stat) await fs.unlink(file);
      let total = 0,
        count = 0;
      for (const name of await fs.readdir(root)) {
        if (!/^[a-f0-9]{64}\.\d+\.part$/.test(name)) continue;
        const other = path.join(root, name),
          info = await fs.lstat(other).catch(() => null);
        if (!info?.isFile()) continue;
        if (!active.has(other) && Date.now() - info.mtimeMs > ttl)
          await fs.unlink(other).catch(() => {});
        else {
          total += Number(name.split(".")[1]);
          count++;
        }
      }
      if (
        count + active.size > 128 ||
        total +
          [...active].reduce(
            (sum, key) => sum + Number(path.basename(key).split(".")[1]),
            0,
          ) >
          16 * 1024 ** 3
      )
        throw new SyncError("SERVER_ERROR");
      offset = 0;
    }
    if (offset > size) throw new SyncError("INVALID_PAYLOAD");
    if (offset !== size && offset % PART) {
      offset -= offset % PART;
      await fs.truncate(file, offset);
    }
    return await run(file, offset, id);
  } finally {
    active.delete(file);
  }
}
export async function append(file: string, offset: number, data: Buffer) {
  const handle = await fs.open(file, offset ? "a" : "w", 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}
export async function publish(
  m: Transfer,
  file: string,
  mime: string,
  filename: string,
) {
  if (
    (await fs.stat(file)).size !== m.size ||
    (await fileHash(file)) !== m.hash
  ) {
    await fs.unlink(file);
    throw new SyncError("VALIDATION_FAILED");
  }
  const ext = path.extname(filename);
  const key =
    getUploadMonthPath() +
    "/" +
    randomUUID() +
    (/^[.][a-z0-9]{1,16}$/i.test(ext) ? ext : ".bin");
  await writeAttachmentObjectFromFile(key, file, mime);
  return key;
}
export async function segment(key: string, start: number, size: number) {
  if (
    !validPath(key) ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start >= size ||
    start % PART
  )
    throw new SyncError("INVALID_PAYLOAD");
  const end = Math.min(start + PART, size) - 1;
  const bytes = await readAttachmentRange(key, start, end);
  if (!bytes || bytes.length !== end - start + 1)
    throw new SyncError("BLOB_NOT_READY");
  return bytes;
}
