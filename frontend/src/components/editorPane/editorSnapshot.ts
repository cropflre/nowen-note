import type { NoteEditorHandle } from "@/components/editors/types";

export function getCurrentEditorSnapshot(
  editorHandleRef: React.RefObject<NoteEditorHandle | null>,
): { content: string; contentText: string; title?: string } | null {
  try {
    const snap = editorHandleRef.current?.getSnapshot?.();
    return snap && typeof snap.content === "string" ? snap : null;
  } catch {
    return null;
  }
}
