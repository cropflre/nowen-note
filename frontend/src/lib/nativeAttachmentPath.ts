/**
 * v1.5.0 起的手机版曾把本机文件路径写进正文：
 * `https://localhost/_capacitor_file_/…/attachments/<16 位账号哈希>/<附件编号>`。
 * iOS 的应用目录里本身就有 uuid，所以编号只取账号哈希后面那一段。
 * 与 backend/src/lib/attachmentRefs.ts 是同一条规则，改动时两边一起改。
 */
const NATIVE_ATTACHMENT_URL = String.raw`(?:https?|capacitor)://localhost(?::\d+)?/_(?:capacitor_file|app_file)_/[^\s"'<>()\\]*?/attachments/[0-9a-f]{16}/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![\w-])`;

export function extractNativeAttachmentId(value: string | null | undefined): string | null {
  return value?.match(new RegExp(`^\\s*${NATIVE_ATTACHMENT_URL}`, "i"))?.[1].toLowerCase() ?? null;
}

/** 把文本里的旧本机路径换成稳定地址，其余内容不变；没有旧路径时原样返回。 */
export function replaceNativeAttachmentUrls(text: string): string {
  return text.replace(new RegExp(NATIVE_ATTACHMENT_URL, "gi"), (_match, id: string) => `/api/attachments/${id.toLowerCase()}`);
}
