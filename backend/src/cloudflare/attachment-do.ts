import { DurableObject } from "cloudflare:workers";
import { CLOUDFLARE_ATTACHMENT_MAX_BYTES, type RuntimeAttachmentStorage } from "../services/attachment-runtime-storage";

export const ATTACHMENT_CHUNK_BYTES = 512 * 1024;
const DEFAULT_MAX_DATABASE_BYTES = 900_000_000;

export class AttachmentDO extends DurableObject {
  protected readonly maxDatabaseBytes: number = DEFAULT_MAX_DATABASE_BYTES;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS attachment_objects (
        key TEXT PRIMARY KEY, size INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS attachment_chunks (
        key TEXT NOT NULL, ordinal INTEGER NOT NULL, data BLOB NOT NULL,
        PRIMARY KEY (key, ordinal)
      );
    `);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const key = url.searchParams.get("key");
    if (url.pathname !== "/" || !key) return new Response(null, { status: 400 });

    const { sql } = this.ctx.storage;
    if (request.method === "PUT") {
      const declaredSize = Number(request.headers.get("content-length"));
      if (declaredSize > CLOUDFLARE_ATTACHMENT_MAX_BYTES) return new Response(null, { status: 413 });
      const bytes = await request.arrayBuffer();
      if (bytes.byteLength > CLOUDFLARE_ATTACHMENT_MAX_BYTES) return new Response(null, { status: 413 });
      try {
        this.ctx.storage.transactionSync(() => {
          sql.exec("DELETE FROM attachment_chunks WHERE key = ?", key);
          for (let offset = 0; offset < bytes.byteLength; offset += ATTACHMENT_CHUNK_BYTES) {
            sql.exec("INSERT INTO attachment_chunks VALUES (?, ?, ?)", key, offset / ATTACHMENT_CHUNK_BYTES,
              bytes.slice(offset, offset + ATTACHMENT_CHUNK_BYTES));
          }
          sql.exec("INSERT OR REPLACE INTO attachment_objects VALUES (?, ?)", key, bytes.byteLength);
          if (sql.databaseSize > this.maxDatabaseBytes) throw new AttachmentCapacityError();
        });
        return new Response(null, { status: 204 });
      } catch (error) {
        if (error instanceof AttachmentCapacityError || (error instanceof Error && /SQLITE_FULL|database or disk is full/i.test(error.message))) {
          return new Response(null, { status: 507 });
        }
        throw error;
      }
    }

    if (request.method === "DELETE") {
      this.ctx.storage.transactionSync(() => {
        sql.exec("DELETE FROM attachment_chunks WHERE key = ?", key);
        sql.exec("DELETE FROM attachment_objects WHERE key = ?", key);
      });
      return new Response(null, { status: 204 });
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { Allow: "GET, HEAD, PUT, DELETE" } });
    }

    const object = sql.exec("SELECT size FROM attachment_objects WHERE key = ?", key).toArray()[0];
    if (!object) return new Response(null, { status: 404 });
    const size = Number(object.size);
    if (request.method === "HEAD") return new Response(null, { headers: { "content-length": String(size) } });

    let start = 0;
    let end = size - 1;
    const rangeHeader = request.headers.get("range");
    if (rangeHeader) {
      const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
      start = Number(match?.[1]);
      const requestedEnd = Number(match?.[2]);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || start >= size || requestedEnd < start) {
        return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
      }
      end = Math.min(requestedEnd, end);
    }

    const output = new Uint8Array(end - start + 1);
    let written = 0;
    if (output.byteLength) {
      const first = Math.floor(start / ATTACHMENT_CHUNK_BYTES);
      const last = Math.floor(end / ATTACHMENT_CHUNK_BYTES);
      const chunks = sql.exec(
        "SELECT ordinal, data FROM attachment_chunks WHERE key = ? AND ordinal BETWEEN ? AND ? ORDER BY ordinal", key, first, last,
      ).toArray();
      if (chunks.length !== last - first + 1) return new Response(null, { status: 500 });
      for (const chunk of chunks) {
        const chunkOffset = Number(chunk.ordinal) * ATTACHMENT_CHUNK_BYTES;
        const data = new Uint8Array(chunk.data as ArrayBuffer).subarray(
          Math.max(0, start - chunkOffset), end - chunkOffset + 1,
        );
        output.set(data, written);
        written += data.byteLength;
      }
    }
    if (written !== output.byteLength) return new Response(null, { status: 500 });
    return new Response(output, {
      status: rangeHeader ? 206 : 200,
      headers: {
        "content-length": String(output.byteLength),
        ...(rangeHeader ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
      },
    });
  }
}

class AttachmentCapacityError extends Error {}

export function createDurableAttachmentStorage(namespace: DurableObjectNamespace): RuntimeAttachmentStorage {
  async function request(key: string, method: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL("https://attachments.internal/");
    url.searchParams.set("key", key.replace(/^\/+/, ""));
    const response = await namespace.get(namespace.idFromName("main")).fetch(new Request(url, { ...init, method }));
    if (response.ok || response.status === 404 || response.status === 416) return response;
    if (response.status === 507) {
      throw Object.assign(new Error("Cloudflare 附件存储已达容量上限"), { code: "ENOSPC" });
    }
    throw new Error("Cloudflare 附件存储暂不可用");
  }

  return {
    async put(key, bytes) {
      if (bytes.byteLength > CLOUDFLARE_ATTACHMENT_MAX_BYTES) throw new Error("Cloudflare 附件最多 8 MiB");
      const response = await request(key, "PUT", { body: Uint8Array.from(bytes) });
      if (response.status !== 204) throw new Error("Cloudflare 附件写入未确认");
    },
    async get(key, range) {
      const response = await request(key, "GET", range
        ? { headers: { Range: `bytes=${range.start}-${range.end}` } }
        : undefined);
      return response.ok ? response.arrayBuffer() : null;
    },
    async size(key) {
      const response = await request(key, "HEAD");
      if (!response.ok) return null;
      const length = response.headers.get("content-length");
      const size = Number(length);
      if (length === null || !Number.isSafeInteger(size) || size < 0) {
        throw new Error("Cloudflare 附件大小未确认");
      }
      return size;
    },
    async delete(key) {
      const response = await request(key, "DELETE");
      if (response.status !== 204) throw new Error("Cloudflare 附件删除未确认");
    },
  };
}
