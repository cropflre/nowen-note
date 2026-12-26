import type { MobileSyncAppliedDetail } from "./mobileSyncStatus";

export type EditorSavePayload = {
  title?: string;
  content?: string;
  contentText?: string;
};

export function shouldSkipUnchangedTitleOnlyUpdate(
  currentTitle: string,
  data: EditorSavePayload,
): boolean {
  const hasContentPatch =
    data.content !== undefined || data.contentText !== undefined;
  if (hasContentPatch) return false;
  return data.title !== undefined && data.title === currentTitle;
}

export function isRemoteVersionNewer(
  current: { id: string; version: number } | null | undefined,
  remote: { noteId?: string; id?: string; version?: number } | null | undefined,
): boolean {
  if (!current || !remote || typeof remote.version !== "number") return false;
  const remoteId = remote.noteId ?? remote.id;
  return remoteId === current.id && remote.version > current.version;
}

/**
 * 桌面端同步推送确认只改写了本机版本号（正文不变）：内嵌后端广播的 note:updated 带
 * rebasedFromVersion。编辑器手里正是改号前的版本号时直接改用新版本号——否则下一次保存
 * 会被判 409 只存进草稿，之后真正的远端更新也会因版本号"不比我新"被忽略。
 */
export function isNoteVersionRebase(
  current: { id: string; version: number } | null | undefined,
  message: { noteId?: string; id?: string; version?: number; rebasedFromVersion?: number } | null | undefined,
): boolean {
  if (!current || !message) return false;
  const id = message.noteId ?? message.id;
  return id === current.id
    && typeof message.version === "number" && Number.isSafeInteger(message.version) && message.version > 0
    && typeof message.rebasedFromVersion === "number"
    && message.rebasedFromVersion === current.version
    && message.version !== current.version;
}

type EditorSnapshot = { content: string; contentText: string; title?: string };
type PersistedNoteBody = { id: string; content: string; title: string };

/**
 * The editor's own serialization of one exact persisted body. Rich-text editors
 * re-serialize Markdown or older JSON differently, so byte equality with the
 * persisted body cannot by itself prove that the user has typed something.
 */
export type EditorCleanBaseline = {
  noteId: string;
  editorMode: string;
  noteContent: string;
  noteTitle: string;
  editorContent: string;
  editorTitle: string;
};

export function captureEditorCleanBaseline(
  note: PersistedNoteBody,
  snapshot: EditorSnapshot,
  editorMode: string,
): EditorCleanBaseline {
  return {
    noteId: note.id,
    editorMode,
    noteContent: note.content,
    noteTitle: note.title,
    editorContent: snapshot.content,
    editorTitle: snapshot.title ?? note.title,
  };
}

/**
 * 一次保存有了结果：服务器存下的正文在编辑器里就是送出的那一份。Word 不认服务器补的块编号，
 * 两边一直不会逐字相同。只存标题时，正文的对应关系不变。
 */
export function baselineAfterSave(
  previous: EditorCleanBaseline | null,
  stored: PersistedNoteBody,
  sentContent: string | undefined,
  editorMode: string,
): EditorCleanBaseline | null {
  const shown = sentContent
    ?? (previous?.noteId === stored.id && previous.noteContent === stored.content ? previous.editorContent : undefined);
  if (shown === undefined) return previous;
  return captureEditorCleanBaseline(stored, { content: shown, contentText: "", title: stored.title }, editorMode);
}

/** Unsaved edits exist only when the editor differs from the clean rendering of the persisted body. */
export function hasUnsavedEditorChanges({
  note,
  snapshot,
  baseline,
  editorMode,
}: {
  note: PersistedNoteBody;
  snapshot: EditorSnapshot | null;
  baseline: EditorCleanBaseline | null;
  editorMode: string;
}): boolean {
  if (!snapshot) return false;
  const title = snapshot.title ?? note.title;
  // Plain text is derived from the body; equal bodies are never an unsaved edit.
  if (snapshot.content === note.content && title === note.title) return false;
  const matches = !!baseline
    && baseline.noteId === note.id
    && baseline.editorMode === editorMode
    && baseline.noteContent === note.content
    && baseline.noteTitle === note.title;
  // Without a clean rendering of this exact body, protect the editor contents.
  if (!matches) return true;
  return snapshot.content !== baseline.editorContent || title !== baseline.editorTitle;
}

type FetchedNoteState = {
  id: string;
  version: number;
  /** Accepted but intentionally not compared (see below). */
  updatedAt?: string;
  title?: string;
  content?: string;
  tags?: Array<{ id: string }>;
};

function tagIdentity(tags: Array<{ id: string }> | undefined): string {
  return (tags || []).map((tag) => tag.id).sort().join("\u0000");
}

/**
 * Whether a persisted note read after a sync Apply differs from the open note.
 * Live Yjs persistence and tag links can change a note without a version bump.
 */
export function isFetchedRemoteNoteNewer(
  local: FetchedNoteState | null | undefined,
  fresh: FetchedNoteState | null | undefined,
  resolved?: MobileSyncAppliedDetail["resolvedNote"],
): boolean {
  if (!local || !fresh || local.id !== fresh.id) return false;
  if (fresh.version < local.version) {
    return resolved?.id === local.id && resolved.previousVersion === local.version && resolved.version === fresh.version;
  }
  if (fresh.version > local.version) return true;
  // Same version: only visible fields count. Timestamps may be formatted
  // differently by local saves and would signal false remote updates.
  return fresh.content !== local.content
    || fresh.title !== local.title
    || tagIdentity(fresh.tags) !== tagIdentity(local.tags);
}

/** 收藏不改版本号：只换星标，正文和其他字段保持当前编辑器里的，不会重新载入。没有变化时返回 null。 */
export function withFetchedFavorite<T extends { isFavorite?: number }>(local: T, fresh: { isFavorite?: number }): T | null {
  return (fresh.isFavorite || 0) === (local.isFavorite || 0) ? null : { ...local, isFavorite: fresh.isFavorite || 0 };
}

export type TiptapSaveAckToken = {
  noteId: string;
  version: number;
  content: string;
  saveGeneration: number;
  preserveLocalEditor: boolean;
};

export function isMatchingTiptapSaveAck({
  noteChanged,
  noteId,
  noteVersion,
  noteContent,
  ack,
}: {
  noteChanged: boolean;
  noteId: string;
  noteVersion: number;
  noteContent: string;
  ack: TiptapSaveAckToken | null;
}): boolean {
  if (noteChanged || !ack || !ack.preserveLocalEditor) return false;
  return ack.noteId === noteId
    && ack.version === noteVersion
    && ack.content === noteContent
    && Number.isSafeInteger(ack.saveGeneration)
    && ack.saveGeneration > 0;
}

export function resolveConfirmedTiptapContent({
  serverContent,
  serverContentText,
  sentContent,
  sentContentText,
  editorSnapshot,
  fallbackContentText,
}: {
  serverContent?: string;
  serverContentText?: string;
  sentContent: string;
  sentContentText?: string;
  editorSnapshot: { content: string; contentText: string } | null;
  fallbackContentText: string;
}): {
  content: string;
  contentText: string;
  preserveLocalEditor: boolean;
} {
  const content = serverContent ?? sentContent;
  const contentText = serverContentText ?? sentContentText ?? fallbackContentText;
  return {
    content,
    contentText,
    preserveLocalEditor: !!editorSnapshot && (
      editorSnapshot.content !== sentContent || editorSnapshot.content === content
    ),
  };
}

/**
 * 判断外部解析后的 Tiptap 文档是否与编辑器当前文档结构等价。
 * Block Patch 服务端新建节点可能省略 schema 默认 attrs（如 textAlign:null / indent:0），
 * 直接做 JSON 字符串比较会误判差异并触发 setContent，打断斜杠菜单或当前选区。
 */
export function isEquivalentTiptapDocument(
  editor: {
    getJSON(): unknown;
    schema: { nodeFromJSON(json: unknown): { eq(other: unknown): boolean } };
    state: { doc: { eq(other: unknown): boolean } };
  },
  parsed: unknown,
): boolean {
  if (JSON.stringify(editor.getJSON()) === JSON.stringify(parsed)) {
    return true;
  }
  if (
    parsed
    && typeof parsed === "object"
    && !Array.isArray(parsed)
    && (parsed as { type?: unknown }).type === "doc"
  ) {
    try {
      const incomingDoc = editor.schema.nodeFromJSON(parsed);
      return editor.state.doc.eq(incomingDoc);
    } catch {
      return false;
    }
  }
  return false;
}
