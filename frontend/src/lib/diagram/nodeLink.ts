import { parseNoteAppPath } from "@/lib/noteDeepLink";

/** 节点链接指向本应用的笔记时返回笔记 id。存的是不带服务器地址的路径，换地址、换设备都能打开。 */
export function getLinkedNoteId(link: unknown): string | null {
  return typeof link === "string" ? parseNoteAppPath(link.trim()).noteId : null;
}

/** 会在页面里执行内容的协议不算数，当成普通文字补 https，点了也不会运行。 */
const KEPT_LINK = /^(?:(?!javascript:|vbscript:|data:)[a-z][a-z\d+.-]*:\/\/|mailto:|tel:|[/#])/i;

/** 整理链接，保存和显示都用：带协议的地址和站内路径原样保留，其余当网址补上 https。 */
export function normalizeNodeLink(value: string): string {
  const link = value.trim();
  return !link || KEPT_LINK.test(link) ? link : `https://${link}`;
}
