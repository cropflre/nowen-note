/**
 * 笔记列表增量读取的分组规则：服务端把可见的笔记按 ID 分成 64 组，每组一个 8 位的内容标记。
 * 与 backend/src/lib/noteListBuckets.ts 必须一致，两端要把同一条笔记分到同一组。
 */
export const NOTE_LIST_BUCKETS = 64;
const TAG_LENGTH = 8;
/** 标记只含 base64url 字符，这个占位不会与任何真实标记相同。 */
const UNKNOWN_TAG = ".".repeat(TAG_LENGTH);

export function noteListBucket(id: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index += 1) hash = Math.imul(hash ^ id.charCodeAt(index), 0x01000193);
  return (hash >>> 0) % NOTE_LIST_BUCKETS;
}

/** 每组一个标记，空字符串表示这一组要重新取。 */
export type NoteListTags = string[];

export function emptyNoteListTags(): NoteListTags {
  return new Array<string>(NOTE_LIST_BUCKETS).fill("");
}

export function parseNoteListTags(value: unknown): NoteListTags | null {
  if (typeof value !== "string" || value.length !== NOTE_LIST_BUCKETS * TAG_LENGTH) return null;
  return Array.from({ length: NOTE_LIST_BUCKETS }, (_, index) => value.slice(index * TAG_LENGTH, (index + 1) * TAG_LENGTH));
}

export function formatNoteListTags(tags: NoteListTags): string {
  return tags.some(Boolean) ? tags.map((tag) => tag || UNKNOWN_TAG).join("") : "";
}
