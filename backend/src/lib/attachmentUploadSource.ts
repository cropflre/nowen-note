/**
 * attachments.uploadSource 的同步与保护规则（1.6.5）。
 *
 * 「清理未引用文件」靠这一列判断哪些文件是用户主动保存的。它以前不随 Sync V2 下发，
 * 另一台电脑上手动上传的文件看起来就和没人引用的内嵌图片一样，会被自动清理，删除再同步回来。
 */

/** 用户在文件管理里主动上传。即使没有笔记引用，也只能由用户显式删除。 */
export const MANUAL_UPLOAD_SOURCE = "file_manager";

/**
 * 对方没有说明来源（旧服务端、旧客户端，或升级前同步过来的旧数据）。
 * 它可能就是手动上传的文件，所以不自动清理；但不当作「手动上传」，不扩大可见范围。
 */
export const UNKNOWN_UPLOAD_SOURCE = "sync_unknown";

const MAX_LENGTH = 64;

/** 自动清理可以考虑的来源；column 是调用方写死的列名。 */
export function autoCleanupAllowedSql(column: string): string {
  return `COALESCE(${column}, '') NOT IN ('${MANUAL_UPLOAD_SOURCE}', '${UNKNOWN_UPLOAD_SOURCE}')`;
}

export function isAutoCleanupProtectedSource(source: string | null | undefined): boolean {
  return source === MANUAL_UPLOAD_SOURCE || source === UNKNOWN_UPLOAD_SOURCE;
}

/**
 * 读取同步载荷里的来源。
 *
 * 明确的 null 表示「不是手动上传」，仍可清理；没有这个字段或值不合法时一律按未知处理，
 * 宁可多留一个文件，也不能把用户的文件当成孤儿。
 */
export function syncedUploadSource(payload: Record<string, unknown>): string | null {
  const value = payload.uploadSource;
  if (value === null) return null;
  return typeof value === "string" && value.length > 0 && value.length <= MAX_LENGTH ? value : UNKNOWN_UPLOAD_SOURCE;
}

/**
 * ON CONFLICT 更新时是否保留本地已有的来源：
 * 手动上传标记不会被同步抹掉（抹掉就等于允许自动清理），未知也不覆盖已知。
 */
export const KEEP_EXISTING_UPLOAD_SOURCE_SQL =
  `(attachments.uploadSource = '${MANUAL_UPLOAD_SOURCE}' OR excluded.uploadSource = '${UNKNOWN_UPLOAD_SOURCE}')`;
