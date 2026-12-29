import { isProtectedNotePayload } from "../lib/encryptedNotes";
import { plainTextFromNoteContent } from "../lib/noteBlocks";

type Note = Record<string, unknown>;
const fixed = [
  "notebookId",
  "contentFormat",
  "note_type",
  "isTrashed",
  "trashedAt",
  "isArchived",
  "isLocked",
  "isPinned",
  "isFavorite",
  "themeId",
  "colorMark",
  "sortOrder",
];
const allowed = (n: Note) =>
  n.workspaceId === null &&
  n.contentFormat === "markdown" &&
  n.note_type === "normal" &&
  !n.isTrashed &&
  !n.isLocked &&
  !n.__delete &&
  !n._deletionRecovery &&
  typeof n.id === "string" &&
  typeof n.notebookId === "string" &&
  typeof n.title === "string" &&
  typeof n.content === "string" &&
  n.content.length <= 64000 &&
  Number.isSafeInteger(n.version) &&
  !isProtectedNotePayload(n);
function choose(base: string, left: string, right: string) {
  if (left === right || right === base) return left;
  if (left === base) return right;
  return null;
}
// Only independent ordinary paragraphs. Fail closed on structured Markdown
// or changed boundaries, even when line-by-line edits appear disjoint.
export function mergeBody(
  base: string,
  left: string,
  right: string,
): string | null {
  const trivial = choose(base, left, right);
  if (trivial !== null) return trivial;
  if (
    [base, left, right].some(
      (s) =>
        /[\r`~|$<>\[\]\\]|^(?:\s*[-+*>#:]|\s*\d+[.)]\s| {4}|\t|\s*=+\s*$)/m.test(
          s,
        ) || s.includes("\n\n\n"),
    )
  )
    return null;
  const [original, a, b] = [base, left, right].map((s) => s.split("\n\n"));
  if (original.length !== a.length || original.length !== b.length) return null;
  const positions = new Map(original.map((s, i) => [s, i]));
  if (
    positions.size !== original.length ||
    [a, b].some(
      (parts) =>
        new Set(parts).size !== parts.length ||
        parts.some((s, i) => positions.has(s) && positions.get(s) !== i),
    )
  )
    return null;
  const result: string[] = [];
  for (let i = 0; i < original.length; i++) {
    const part = choose(original[i], a[i], b[i]);
    if (part === null || !part.trim()) return null;
    result.push(part);
  }
  return result.join("\n\n");
}

export function mergeNote(base: Note, local: Note, remote: Note): Note | null {
  if (
    ![base, local, remote].every(allowed) ||
    remote.id !== base.id ||
    local.id !== base.id ||
    Number(remote.version) <= Number(base.version) ||
    fixed.some(
      (k) =>
        (local[k] ?? null) !== (base[k] ?? null) ||
        (remote[k] ?? null) !== (base[k] ?? null),
    )
  )
    return null;
  const title = choose(
    String(base.title),
    String(local.title),
    String(remote.title),
  );
  const content = mergeBody(
    String(base.content),
    String(local.content),
    String(remote.content),
  );
  if (title === null || content === null) return null;
  return {
    ...local,
    title,
    content,
    contentText: plainTextFromNoteContent(content, "markdown"),
    version: Number(remote.version) + 1,
  };
}

// Engine-local cache. An eviction, restart, or an unobserved base version
// leaves the normal conflict path intact. Never infer ancestry from time.
export class MarkdownBases {
  private readonly bases = new Map<string, Note>();
  remember(row: Note) {
    if (!allowed(row)) return;
    const id = String(row.id);
    this.bases.delete(id);
    if (this.bases.size >= 64)
      this.bases.delete(this.bases.keys().next().value!);
    this.bases.set(id, row);
  }
  get(id: string, version: number | null | undefined) {
    const row = this.bases.get(id);
    return row && row.version === version ? row : null;
  }
}
