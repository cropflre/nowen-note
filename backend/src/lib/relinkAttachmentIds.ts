/** 附件 ID 在正文里的形态。 */
export const ATTACHMENT_ID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** 把文本里出现的旧附件 ID 换成新 ID（键为小写），其他内容原样保留。 */
export function relinkAttachmentIds(text: string, ids: ReadonlyMap<string, string>): string {
  return ids.size ? text.replace(ATTACHMENT_ID_PATTERN, (id) => ids.get(id.toLowerCase()) ?? id) : text;
}
