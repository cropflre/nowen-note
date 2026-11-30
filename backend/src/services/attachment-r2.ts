/**
 * Cloudflare R2 附件驱动。仅当 Worker 入口调用 setAttachmentR2Bucket 后启用，
 * Node / Docker 部署不受影响。
 */
interface R2ObjectBody {
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2BucketLike {
  put(key: string, value: ArrayBuffer | Uint8Array | string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string, options?: { range?: { offset: number; length: number } }): Promise<R2ObjectBody | null>;
  head(key: string): Promise<{ size: number } | null>;
  delete(key: string): Promise<void>;
}

let bucket: R2BucketLike | null = null;

export function setAttachmentR2Bucket(value: R2BucketLike | null | undefined): void {
  bucket = value ?? null;
}

export function getAttachmentR2Bucket(): R2BucketLike | null {
  return bucket;
}

/** R2 键与本地相对路径一一对应，统一加前缀便于与其他对象（如备份）区分。 */
export function r2Key(relPath: string): string {
  return `attachments/${relPath.replace(/^\/+/, "")}`;
}
