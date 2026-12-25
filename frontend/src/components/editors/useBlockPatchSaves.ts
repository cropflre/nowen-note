import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import type { NoteEditorHandle, NoteEditorProps, NoteEditorUpdatePayload } from "@/components/editors/types";
import { clearDraft, saveDraft } from "@/lib/draftStorage";
import { confirmMediaNotePersistence } from "@/lib/mediaInsertionCommit";
import { saveNoteBlocks, type SendBlockPatch } from "@/lib/noteBlockSave";
import { stabilizeNoteContentForPersistence } from "@/lib/noteContentPersistence";
import { isUnconfirmedSave } from "@/lib/noteSaves";
import type { useAppActions } from "@/store/AppContext";
import type { Note } from "@/types";

interface BlockPatchSaveOptions {
  note: Note;
  enabled: boolean;
  /** 存整篇。 */
  onUpdate: NoteEditorProps["onUpdate"];
  editorRef: RefObject<NoteEditorHandle | null>;
  /** 分享页没有应用状态，那里不启用，这里是空的。 */
  actionsRef: RefObject<ReturnType<typeof useAppActions> | null>;
  /** 从底稿到新正文改了哪几块；看不出来时返回 null。 */
  plan: (base: string, next: string) => SendBlockPatch | null;
}

/** 一篇笔记在编辑器里从打开到离开。 */
interface EditSession {
  open: boolean;
  /** 在路上的那一份。`edit` 是没送成时要另外保存的内容，已经有别的内容接替它时为空。 */
  sending: { edit: NoteEditorUpdatePayload | null } | null;
  waiting: NoteEditorUpdatePayload | null;
}

/** 只改标题的那次不带正文，前面还没送到的正文要留着。 */
const continueEdit = (earlier: NoteEditorUpdatePayload | null, later: NoteEditorUpdatePayload): NoteEditorUpdatePayload =>
  (earlier && later.content === undefined ? { ...earlier, title: later.title } : later);

function keepDraft({ id, contentFormat, version }: Note, { content, contentText, title }: NoteEditorUpdatePayload): void {
  if (content === undefined) return;
  try {
    saveDraft({
      noteId: id,
      editorMode: contentFormat === "markdown" ? "md" : "tiptap",
      content,
      contentText: contentText || "",
      title,
      baseVersion: version,
      savedAt: Date.now(),
    });
  } catch { /* 本地存储不可用时继续保存 */ }
}

/** 和整篇保存一样换成附件的长期地址；换不了的由整篇保存去说明。 */
function stableContent(content: string | undefined, { contentFormat }: Note): string | null {
  if (content === undefined) return null;
  try { return stabilizeNoteContentForPersistence(content, contentFormat); } catch { return null; }
}

/**
 * 正文只把改动的几块送给服务器，一次一份，后一份等前一份确认以后再算。
 * 看不出改了哪几块、一起改了标题，或者已经离开编辑器时存整篇。
 */
export function useBlockPatchSaves(options: BlockPatchSaveOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const sessionRef = useRef<EditSession>({ open: false, sending: null, waiting: null });

  const saveFrom = useCallback((base: Note, update: NoteEditorUpdatePayload) => {
    const { enabled, onUpdate, editorRef, actionsRef, plan } = optionsRef.current;
    const session = sessionRef.current;
    const actions = actionsRef.current;
    const isThisNote = !update._noteId || update._noteId === base.id;

    if (isThisNote && session.sending) {
      if (session.open) {
        session.waiting = continueEdit(session.waiting, update);
        keepDraft(base, session.waiting);
        return;
      }
      session.sending.edit = update.content === undefined && session.sending.edit ? continueEdit(session.sending.edit, update) : null;
    }

    const content = isThisNote && session.open && enabled && update.title === base.title ? stableContent(update.content, base) : null;
    const send = content === null ? null : plan(base.content, content);
    if (!actions || content === null || !send) {
      onUpdate(update);
      return;
    }

    const edit = { ...update, content };
    const sending: NonNullable<EditSession["sending"]> = { edit };
    session.sending = sending;
    keepDraft(base, edit);
    actions.setSyncStatus("saving");

    void saveNoteBlocks(base, edit, send).then((saved) => {
      const superseded = !sending.edit;
      const confirmed = !isUnconfirmedSave(saved);
      const { id, title, contentText, contentFormat, notebookId, version, updatedAt } = saved;
      session.sending = null;
      confirmMediaNotePersistence(id, saved.content, confirmed ? "saved" : "queued");
      if (!superseded) {
        actions.updateNoteInList({ id, title, contentText, updatedAt, version, notebookId, workspaceId: saved.workspaceId });
        actions.updateNoteTab({ id, title, updatedAt, contentFormat, isLocked: saved.isLocked, isTrashed: saved.isTrashed, notebookId });
        if (confirmed) clearDraft(id);
      }
      if (!superseded && session.open) {
        // 先让编辑器认出这是自己写的，再写回页面：之后的新输入不能被刚确认的旧正文覆盖。
        if (update._saveGeneration) {
          editorRef.current?.acknowledgeSave?.({
            noteId: id,
            version,
            content: saved.content,
            saveGeneration: update._saveGeneration,
            preserveLocalEditor: session.waiting?.content !== undefined,
          });
        }
        actions.updateActiveNote({ id, title, content: saved.content, contentText, contentFormat, notebookId, version, updatedAt });
        actions.setSyncStatus(confirmed ? "saved" : "queued");
        if (confirmed) actions.setLastSynced(new Date().toISOString());
      }
      const { waiting } = session;
      session.waiting = null;
      if (waiting) saveFrom(superseded ? optionsRef.current.note : saved, waiting);
    }, (error: unknown) => {
      const unsaved = session.waiting ? continueEdit(sending.edit, session.waiting) : sending.edit;
      session.sending = null;
      session.waiting = null;
      console.warn("[block-patch] save failed", error);
      if (unsaved) optionsRef.current.onUpdate(unsaved);
    });
  }, []);

  const noteId = options.note.id;
  // 排在里面那个编辑器拆下来之前：它交出最后几个字时已经不再等了。
  useLayoutEffect(() => {
    const session: EditSession = { open: true, sending: null, waiting: null };
    sessionRef.current = session;
    return () => {
      session.open = false;
      const { sending, waiting } = session;
      session.waiting = null;
      // 只是换个位置重新装上编辑器时，新的那个从这份正文接着写。
      if (sending?.edit) {
        const { content, contentText } = sending.edit;
        optionsRef.current.actionsRef.current?.updateActiveNote({ id: noteId, content, contentText });
      }
      if (waiting) saveFrom(optionsRef.current.note, waiting);
    };
  }, [noteId, saveFrom]);

  const save = useCallback((update: NoteEditorUpdatePayload) => saveFrom(optionsRef.current.note, update), [saveFrom]);
  /** 别处接手了正文（恢复版本、转换格式）：还在等的不再送，在路上的那份不再写回页面。 */
  const discard = useCallback(() => {
    const session = sessionRef.current;
    session.waiting = null;
    if (session.sending) session.sending.edit = null;
  }, []);

  return { save, discard };
}
