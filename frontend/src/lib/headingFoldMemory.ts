/**
 * 每篇笔记在本机折叠了哪些标题。
 * 只存标题的块编号，不存正文，也不参与同步。
 */
export const HEADING_FOLDS_KEY = "nowen.note-heading-folds.v1";
export const HEADING_FOLDS_NOTE_LIMIT = 200;

function readAll(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(HEADING_FOLDS_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export function readHeadingFolds(noteId: string): string[] {
  const blockIds = readAll()[noteId];
  return Array.isArray(blockIds) ? blockIds.filter((id): id is string => typeof id === "string") : [];
}

export function writeHeadingFolds(noteId: string, blockIds: string[]): void {
  // 最近改过的排在最后，超出上限时先丢最早的。
  const notes = Object.entries(readAll()).filter(([id]) => id !== noteId);
  if (blockIds.length) notes.push([noteId, blockIds]);
  try {
    localStorage.setItem(HEADING_FOLDS_KEY, JSON.stringify(Object.fromEntries(notes.slice(-HEADING_FOLDS_NOTE_LIMIT))));
  } catch {
    // 记不住折叠不影响编辑。
  }
}
