import { createHash } from "node:crypto";

/**
 * 整份笔记列表的增量读取。
 *
 * 可见的笔记按 ID 分成固定的 64 组，每组对返回内容算一个标记。客户端带上已有的标记，
 * 服务端只回内容不同的组。标记算的是过滤之后的结果，所以权限、密码目录、收藏发生变化时，
 * 对应的组同样会重新下发，不依赖 updatedAt 或版本号。
 */
export const NOTE_LIST_BUCKETS = 64;
const TAG_LENGTH = 8;

/** 与 frontend/src/lib/noteListBuckets.ts 必须一致：两端要把同一条笔记分到同一组。 */
export function noteListBucket(id: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index += 1) hash = Math.imul(hash ^ id.charCodeAt(index), 0x01000193);
  return (hash >>> 0) % NOTE_LIST_BUCKETS;
}

/** 返回 JSON 文本 `{ tags, items }`：tags 是全部分组的标记，items 只含内容与 known 不同的组。 */
export function changedNoteListJson(
  notes: ReadonlyArray<Record<string, unknown>>,
  known: string,
  stamp: string | null = null,
): string {
  const buckets: Array<Array<Record<string, unknown>>> = Array.from({ length: NOTE_LIST_BUCKETS }, () => []);
  for (const note of notes) buckets[noteListBucket(String(note.id))].push(note);
  let tags = "";
  const changed: string[] = [];
  buckets.forEach((bucket, index) => {
    const rows = JSON.stringify(bucket).slice(1, -1);
    const tag = createHash("sha256").update(rows).digest("base64url").slice(0, TAG_LENGTH);
    tags += tag;
    if (rows && known.slice(index * TAG_LENGTH, (index + 1) * TAG_LENGTH) !== tag) changed.push(rows);
  });
  if (stamp) {
    settledTags.set(stamp, tags);
    if (settledTags.size > MAX_SETTLED_LISTS) settledTags.delete(settledTags.keys().next().value!);
  }
  return `{"tags":"${tags}","items":[${changed.join(",")}]}`;
}

/** 最近算过的整份列表：读取之前的数据库凭据 → 当时的全部标记。 */
const settledTags = new Map<string, string>();
const MAX_SETTLED_LISTS = 200;

/** 客户端手里的标记就是上次算出来的那份，期间又没有任何写入，就不用再读一遍全部笔记。 */
export function isNoteListSettled(stamp: string | null, known: string): boolean {
  return stamp !== null && settledTags.get(stamp) === known;
}
