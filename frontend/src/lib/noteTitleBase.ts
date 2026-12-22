import type { Note } from "@/types";

/**
 * 只改标题的保存可以带上 `baseTitle`：用户动手改之前看到的标题。
 *
 * 正文由实时协同写回时，笔记版本号会自己往前走，编辑器手里的版本号随之过期。服务器上的标题
 * 仍是 `baseTitle`，说明没人动过它，可以直接写入；标题或格式在别处改过的，仍按版本冲突处理。
 *
 * 只有正文由协同文档负责的编辑器才能带它。其余编辑器存完标题就会采用新版本号，手里的旧正文
 * 会在下一次保存时盖掉别处刚写的正文。
 */
type TitleWrite = Record<string, unknown>;

/** 只改标题，并且服务器上的标题和格式仍是改之前那一份。 */
export function isUntouchedTitleWrite(server: Pick<Note, "title" | "contentFormat">, data: TitleWrite): boolean {
  return typeof data.baseTitle === "string"
    && typeof data.title === "string"
    && data.content === undefined
    && data.contentText === undefined
    && server.title === data.baseTitle
    && (data.contentFormat === undefined || data.contentFormat === server.contentFormat);
}

/** 合并还没送达的两次保存：中间那个标题从没到过服务器，基线仍取前一次的；前一次没有基线就不带。 */
export function keepEarliestTitleBase<T extends TitleWrite>(previous: TitleWrite | null, merged: T): T {
  if (previous?.title === undefined) return merged;
  const kept: T = { ...merged, baseTitle: previous.baseTitle };
  if (kept.baseTitle === undefined) delete kept.baseTitle;
  return kept;
}
