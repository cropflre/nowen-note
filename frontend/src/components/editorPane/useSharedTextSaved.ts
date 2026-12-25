import { useEffect, useState } from "react";
import type { NoteEditorHandle } from "@/components/editors/types";
import { confirmMediaNotePersistence, isAwaitingMediaCommit } from "@/lib/mediaInsertionCommit";
import { stabilizeNoteContentForPersistence } from "@/lib/noteContentPersistence";
import { rememberSharedSave } from "@/lib/noteSyncSafety";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import type { NowenYjsProvider, PersistedNoteText, ProviderDurabilityState } from "@/lib/yjsProvider";
import type { useAppActions } from "@/store/AppContext";
import type { Note } from "@/types";
import { getCurrentEditorSnapshot } from "./editorSnapshot";

interface SharedTextSavedOptions {
  provider: NowenYjsProvider | null;
  activeNoteRef: React.MutableRefObject<Note | null>;
  editorHandleRef: React.RefObject<NoteEditorHandle | null>;
  actions: ReturnType<typeof useAppActions>;
}

/** 正文走协同时不经过普通保存，送到和写回笔记以后该做的事在这里补上。 */
export function useSharedTextSaved({ provider, activeNoteRef, editorHandleRef, actions }: SharedTextSavedOptions): void {
  const [scope] = useState(getOfflineQueueStorageKey);

  useEffect(() => {
    if (!provider) return;
    const { noteId } = provider;
    const sharedText = () => (editorHandleRef.current?.isShared?.() ? getCurrentEditorSnapshot(editorHandleRef) : null);

    const offDurability = provider.on("durability", ({ status }: ProviderDurabilityState) => {
      if ((status !== "saved" && status !== "local") || !isAwaitingMediaCommit(noteId)) return;
      const text = sharedText();
      if (text) confirmMediaNotePersistence(noteId, text.content, status === "saved" ? "saved" : "queued");
    });

    const offPersisted = provider.on("persisted", ({ version, updatedAt }: PersistedNoteText) => {
      const note = activeNoteRef.current;
      // 还有字没送到时，服务器存的不是眼前这一份；送到以后它会再写回一次。
      if (note?.id !== noteId || version < note.version || provider.getDurabilityState().dirty) return;
      const text = sharedText();
      if (!text) return;
      let content: string;
      try {
        content = stabilizeNoteContentForPersistence(text.content, "markdown");
      } catch {
        return; // 还带着临时图片地址，服务器也不会写回这样的正文
      }
      const saved = { content, contentText: text.contentText, version, updatedAt: updatedAt ?? note.updatedAt };
      actions.updateActiveNote({ id: noteId, ...saved });
      actions.updateNoteInList({ id: noteId, contentText: saved.contentText, updatedAt: saved.updatedAt, version });
      actions.updateNoteTab({ id: noteId, updatedAt: saved.updatedAt });
      const confirmed = rememberSharedSave(noteId, saved);
      if (!confirmed) return;
      import("@/lib/syncEngine")
        .then(({ cacheNoteContent }) => cacheNoteContent(confirmed, scope))
        .catch((error) => console.warn("[EditorPane] cache collaborative text failed:", error));
    });

    return () => { offDurability(); offPersisted(); };
  }, [provider, activeNoteRef, editorHandleRef, actions, scope]);
}
