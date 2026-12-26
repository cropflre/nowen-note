import React, { useMemo } from "react";

import DeckPreview from "@/components/DeckPreview";
import { MarkdownPreview } from "@/components/MarkdownPreview";
import TiptapEditor from "@/components/TiptapEditor";
import ExcelWorkbookPreview from "@/components/ExcelWorkbookPreview";
import SheetTablePreview from "@/components/SheetTablePreview";
import { resolveNoteViewer } from "@/lib/noteViewer";
import { renderSharedMindMapSnapshot } from "@/lib/sharedMindMapSnapshots";
import type { PublicKnowledgeResourceContent } from "@/lib/notebookPublicationApi";
import type { Note } from "@/types";

export default function PublicKnowledgeResourceRenderer({
  resource,
}: {
  resource: PublicKnowledgeResourceContent;
}) {
  const fakeNote = useMemo<Note | null>(() => {
    if (resource.resourceType !== "note") return null;
    return {
      id: resource.resourceId,
      userId: "public",
      notebookId: resource.notebookId || "",
      workspaceId: null,
      title: resource.title || "",
      content: resource.content || "{}",
      contentText: resource.contentText || "",
      isPinned: 0,
      isFavorite: 0,
      isLocked: 1,
      isArchived: 0,
      isTrashed: 0,
      trashedAt: null,
      sortOrder: 0,
      version: resource.version || 0,
      createdAt: resource.updatedAt,
      updatedAt: resource.updatedAt,
      contentFormat: resource.contentFormat || "tiptap-json",
      tags: [],
    } as Note;
  }, [resource]);

  if (resource.resourceType === "note") {
    const viewer = resolveNoteViewer(resource);
    if (viewer === "ppt") return <DeckPreview content={resource.content || ""} />;
    if (viewer === "plaintext") {
      return <pre className="whitespace-pre-wrap break-words" style={{ fontFamily: "inherit" }}>{resource.content}</pre>;
    }
    return resource.contentFormat === "md" ? (
      <MarkdownPreview markdown={resource.content || ""} compact className="p-0" />
    ) : fakeNote ? (
      <TiptapEditor
        key={fakeNote.id}
        note={fakeNote}
        editable={false}
        onUpdate={() => undefined}
        isGuest
        presentationMode
      />
    ) : null;
  }

  if (resource.resourceType === "mindmap") {
    const html = renderSharedMindMapSnapshot({
      id: resource.resourceId,
      title: resource.title,
      data: resource.data || "",
      updatedAt: resource.updatedAt,
    });
    return (
      <div
        className="public-mindmap-resource"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }

  if (resource.resourceType === "excel") {
    return <ExcelWorkbookPreview data={resource.data || "{}"} title={resource.title} />;
  }

  if (resource.resourceType === "sheet") {
    return <SheetTablePreview data={resource.data || "{}"} />;
  }

  return null;
}
