export const CLOUDFLARE_ATTACHMENT_MAX_BYTES = 8 * 1024 * 1024;

export interface RuntimeAttachmentStorage {
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string, range?: { start: number; end: number }): Promise<ArrayBuffer | null>;
  size(key: string): Promise<number | null>;
  delete(key: string): Promise<void>;
}

let storage: RuntimeAttachmentStorage | null = null;

export function setRuntimeAttachmentStorage(value: RuntimeAttachmentStorage | null): void {
  storage = value;
}

export function getRuntimeAttachmentStorage(): RuntimeAttachmentStorage | null {
  return storage;
}
