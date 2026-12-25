/**
 * 判断两份标题和正文是不是同一份，以及别处有没有改过正文。
 *
 * 版本号变了不等于内容变了：置顶、移动会推进版本号，自己送出去却没收到回音的那一次也会。
 * 所以记下“这次修改已经包含在内”的几份内容，服务器上的正好是其中一份，接着写就不会盖掉别人的字。
 */
import { withoutInternalMarkdownMarkers } from "@/lib/markdownUserContent";

const FIELDS = ["title", "content", "contentFormat"] as const;

type NoteBody = { [field in (typeof FIELDS)[number]]?: unknown };

/** 一份标题加正文的记号。正文只留指纹，能跟着待发的修改一起存进本机。 */
export type NoteBodyMark = { [field in (typeof FIELDS)[number]]?: string };

/** 一直连不上时每次保存都会多一份，只留最近这些。 */
const MAX_MARKS = 100;
const SEEN_VERSIONS = 30;

/** 服务器存 Markdown 时会给新段落补上隐藏编号，换行统一成 \n，存下来的和送出去的因此不逐字相同，这不算别处的修改。 */
const comparable = (value: unknown) => (typeof value === "string"
  ? withoutInternalMarkdownMarkers(value.includes("\r") ? value.replace(/\r\n?/g, "\n") : value)
  : value);

export function fingerprintNoteContent(value: unknown): string | undefined {
  const content = comparable(value);
  if (typeof content !== "string") return undefined;
  let hash = 0x811c9dc5;
  for (let index = 0; index < content.length; index += 1) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${content.length}:${hash.toString(16).padStart(8, "0")}`;
}

/** 纯文本由服务器从正文重新提取，和编辑器算的不逐字相同，所以不比较它。 */
export const sameNoteBody = (left: NoteBody, right: NoteBody) =>
  FIELDS.every((field) => left[field] === right[field] || (field === "content" && comparable(left.content) === comparable(right.content)));

/** 笔记上已经是这次要写的内容；没带的部分不比较。 */
export const hasWrittenBody = (note: NoteBody, written: NoteBody) =>
  sameNoteBody(note, { title: written.title ?? note.title, content: written.content ?? note.content, contentFormat: written.contentFormat ?? note.contentFormat });

/** 只改标题的保存没有带正文，正文沿用 `base` 的。 */
export function markNoteBody(body: NoteBody, base?: NoteBodyMark): NoteBodyMark {
  return {
    title: typeof body.title === "string" ? body.title : base?.title,
    content: fingerprintNoteContent(body.content) ?? base?.content,
    contentFormat: typeof body.contentFormat === "string" ? body.contentFormat : base?.contentFormat,
  };
}

const sameMark = (left: NoteBodyMark, right: NoteBodyMark) => FIELDS.every((field) => left[field] === right[field]);

export function addNoteBodyMark(marks: readonly NoteBodyMark[] | undefined, mark: NoteBodyMark | undefined): NoteBodyMark[] {
  const known = [...(marks ?? [])];
  if (!mark || FIELDS.some((field) => mark[field] === undefined) || known.some((item) => sameMark(item, mark))) return known;
  known.push(mark);
  // 第一份是动手改时的那一版，一直留着。
  return known.length > MAX_MARKS ? [known[0], ...known.slice(1 - MAX_MARKS)] : known;
}

/** 只改了标题：正文仍是其中某一份时，改完标题的这一份也算在内。 */
export function addRetitledBody(marks: readonly NoteBodyMark[] | undefined, saved: NoteBody): NoteBodyMark[] {
  const mark = markNoteBody(saved);
  const sameContent = marks?.some((item) => item.content === mark.content && item.contentFormat === mark.contentFormat);
  return addNoteBodyMark(marks, sameContent ? mark : undefined);
}

/** 服务器现在的标题、正文和格式是不是其中某一份。`written` 里没带的标题或正文不会写过去，不用比较。 */
export function isKnownNoteBody(server: NoteBody, known: readonly NoteBodyMark[] | undefined, written: NoteBody = server): boolean {
  const current = markNoteBody(server);
  const compared = FIELDS.filter((field) => (field === "title" ? written.title : written.content) !== undefined);
  return compared.length > 0 && compared.every((field) => current[field] !== undefined)
    && !!known?.some((mark) => compared.every((field) => mark[field] === current[field]));
}

const seenBodies = new Map<string, Map<number, NoteBodyMark>>();

/**
 * 记下服务器上某个版本的正文。别处有没有改过，要跟动手改时的那一版比：
 * 跟最近一次读到的比，会把刚读到的别处修改也当成“没变过”而盖掉。
 */
export function rememberServerBody(note: NoteBody & { id: string; version: number }): void {
  const versions = seenBodies.get(note.id) ?? new Map<number, NoteBodyMark>();
  // 同一个版本号以先看到的为准：编辑器里的内容是从那一份改来的。
  if (versions.has(note.version)) return;
  versions.set(note.version, markNoteBody(note));
  if (versions.size > SEEN_VERSIONS) versions.delete(versions.keys().next().value as number);
  seenBodies.set(note.id, versions);
}

export const getServerBodyAt = (noteId: string, version: unknown): NoteBodyMark | undefined =>
  (typeof version === "number" ? seenBodies.get(noteId)?.get(version) : undefined);

/** 这个页面的编号。几个标签页共用一份待发队列和草稿，靠它分清是哪一页写的；重新打开页面会换一个。 */
export const PAGE_ID = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

const pageBodies = new Map<string, Map<number, NoteBodyMark[]>>();

export function forgetSeenBodies(): void {
  seenBodies.clear();
  pageBodies.clear();
}

/**
 * 记下本页编辑器显示过和写过的正文，按动手改时的版本号分开。
 * 编辑器里接着写的内容都是从它们改来的，所以盖掉它们不会丢字；不在里面的，就是别的标签页或别的设备写的。
 */
export function rememberPageBody(noteId: string, body: NoteBody & { version?: unknown }): void {
  if (typeof body.version !== "number" || typeof body.content !== "string") return;
  const versions = pageBodies.get(noteId) ?? new Map<number, NoteBodyMark[]>();
  const marks = versions.get(body.version) ?? [];
  const base = marks[marks.length - 1] ?? getServerBodyAt(noteId, body.version);
  versions.set(body.version, addNoteBodyMark(marks, markNoteBody(body, base)));
  if (versions.size > SEEN_VERSIONS) versions.delete(versions.keys().next().value as number);
  pageBodies.set(noteId, versions);
}

export const hasPageBodies = (noteId: string) => pageBodies.has(noteId);

/** 本页从服务器的这一版开始，显示过和写过的正文。 */
export const getPageBodies = (noteId: string, version: number): readonly NoteBodyMark[] => pageBodies.get(noteId)?.get(version) ?? [];

export function isPageBody(noteId: string, content: unknown): boolean {
  const mark = fingerprintNoteContent(content);
  return mark !== undefined && [...(pageBodies.get(noteId)?.values() ?? [])].some((marks) => marks.some((item) => item.content === mark));
}
