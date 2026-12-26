import React, { useCallback, useMemo, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import type { NoteEditorHandle, NoteEditorProps } from "@/components/editors/types";
import { resolveNoteViewer } from "@/lib/noteViewer";
import type { Note, SharedNoteContent } from "@/types";

type SharedEditor = React.ComponentType<NoteEditorProps & React.RefAttributes<NoteEditorHandle>>;

// 只读打开分享时不下载编辑器。
function lazyEditor(load: () => Promise<{ default: SharedEditor }>) {
  return React.lazy(async () => {
    const { initializeSharedEditorRuntime } = await import("@/lib/sharedEditorRuntime");
    await initializeSharedEditorRuntime();
    return load();
  });
}

const PlainTextEditor = lazyEditor(() => import("@/components/PlainTextEditor"));
const MarkdownEditor = lazyEditor(() => import("@/components/MarkdownEditor"));
const WordDocumentEditor = lazyEditor(() => import("@/components/WordDocumentEditor"));
const TiptapEditor = lazyEditor(() => import("@/components/TiptapEditor"));

interface GuestNoteEditorProps {
  shareToken: string;
  content: SharedNoteContent;
  editorRef: Ref<NoteEditorHandle>;
  editable: boolean;
  onUpdate: NoteEditorProps["onUpdate"];
}

/** 访客编辑分享出来的笔记，按笔记类型选编辑器，和主编辑区一致。 */
export default function GuestNoteEditor({ shareToken, content, editorRef, editable, onUpdate }: GuestNoteEditorProps) {
  const { t } = useTranslation();
  const viewer = resolveNoteViewer(content);
  const structured = viewer === "richtext" || viewer === "word";
  const { noteId, content: body, contentText, contentFormat, noteType, version, updatedAt, isLocked } = content;
  // 前一次保存的回应带回来的标题，可能比访客刚写下的旧。
  const [writtenTitle, setWrittenTitle] = useState<string | null>(null);
  const title = writtenTitle ?? content.title;
  const handleUpdate = useCallback<NoteEditorProps["onUpdate"]>((edit) => {
    setWrittenTitle(edit.title);
    return onUpdate(edit);
  }, [onUpdate]);
  const note = useMemo<Note>(() => ({
    id: noteId || shareToken,
    userId: "",
    notebookId: "",
    workspaceId: null,
    title: title || "",
    content: body || (structured ? "{}" : ""),
    contentText: contentText || "",
    isPinned: 0,
    isFavorite: 0,
    isLocked: isLocked ? 1 : 0,
    isArchived: 0,
    isTrashed: 0,
    trashedAt: null,
    sortOrder: 0,
    version: version || 0,
    createdAt: updatedAt,
    updatedAt,
    contentFormat: contentFormat || "tiptap-json",
    noteType,
    tags: [],
  } as Note), [noteId, shareToken, title, body, structured, contentText, isLocked, version, updatedAt, contentFormat, noteType]);
  const Editor = viewer === "plaintext" ? PlainTextEditor
    : viewer === "markdown" ? MarkdownEditor
    : viewer === "word" ? WordDocumentEditor
    : TiptapEditor;
  return (
    // 编辑区自己滚动：工具栏不随正文滚走，纯文本编辑器也不会缩成两三行。
    <div className="shared-note-editor flex h-[calc(100dvh-12rem)] min-h-[420px] flex-col">
      <React.Suspense fallback={<div role="status">{t("sharedReader.editorLoading")}</div>}>
        <Editor ref={editorRef} note={note} onUpdate={handleUpdate} editable={editable} isGuest />
      </React.Suspense>
    </div>
  );
}
