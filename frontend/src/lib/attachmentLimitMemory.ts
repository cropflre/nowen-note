/** 不依赖 api，供同步引擎直接引用，避免加载时循环依赖。 */
export const MAX_ATTACHMENT_LIMIT_BYTES = 10_240 * 1024 * 1024;

export function normalizeAttachmentLimit(value: unknown): number | null {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_ATTACHMENT_LIMIT_BYTES) return null;
  return Math.floor(parsed);
}

const storedLimitKey = (baseUrl: string) => `nowen.attachmentLimit:${baseUrl.replace(/\/+$/, "")}`;

/** 记住服务器给过的上限，手机断网插入附件时沿用。 */
export function rememberAttachmentLimit(value: unknown, baseUrl: string): void {
  const limit = normalizeAttachmentLimit(value);
  if (!limit) return;
  try { localStorage.setItem(storedLimitKey(baseUrl), String(limit)); } catch { /* 存不下就由服务器在上传时判定 */ }
}

export function readRememberedAttachmentLimit(baseUrl: string): number | null {
  try { return normalizeAttachmentLimit(localStorage.getItem(storedLimitKey(baseUrl))); } catch { return null; }
}
