import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useSyncExternalStore,
} from "react";

import type { NoteEditorHandle, NoteEditorProps } from "@/components/editors/types";
import { useBlockPatchSaves } from "@/components/editors/useBlockPatchSaves";
import {
  getActiveEditorRuntimeState,
  subscribeEditorRuntime,
} from "@/lib/editorRuntimeStore";
import { shouldPublishRealtimeTiptapOutline } from "@/lib/tiptapDerivedRuntime";
import { patchTiptapBlocks } from "@/lib/blockPatchApi";
import { planTiptapBlockPatch } from "@/lib/tiptapBlockPatchPlannerRuntime";
import { resolveTiptapBlockPatchEnabled, TIPTAP_BLOCK_PATCH_OVERRIDE_KEY } from "@/lib/tiptapBlockPatchRuntime";
import { clearDraft } from "@/lib/draftStorage";
import type { SendBlockPatch } from "@/lib/noteBlockSave";
import type { YjsSubdocumentUpdateResult } from "@/lib/api";
import { useAppActions } from "@/store/AppContext";
import type { Note } from "@/types";
import { isAndroidNativeRuntime } from "@/lib/mobileLocalMode";
import BaseTiptapEditor from "./TiptapEditor";
import WindowedTiptapEditor, { isTiptapSubdocumentWindowingEnabled } from "./WindowedTiptapEditor";

type RuntimeTiptapEditorProps = NoteEditorProps & {
  presentationMode?: boolean;
};

type AppActions = ReturnType<typeof useAppActions>;

function readBlockPatchOverride(): string | null {
  try {
    return localStorage.getItem(TIPTAP_BLOCK_PATCH_OVERRIDE_KEY);
  } catch {
    return null;
  }
}

function planBlockSave(base: string, next: string): SendBlockPatch | null {
  const plan = planTiptapBlockPatch(base, next);
  return plan && ((noteId, request) => patchTiptapBlocks(noteId, { ...request, operations: plan.operations }));
}

/**
 * Public/share routes render the same aliased editor without AppProvider. Keep the context hook in a
 * child which is mounted only when authenticated Block Patch persistence is actually enabled.
 */
function BlockPatchAppActionsBridge({
  target,
}: {
  target: React.MutableRefObject<AppActions | null>;
}) {
  const actions = useAppActions();
  useEffect(() => {
    target.current = actions;
    return () => {
      if (target.current === actions) target.current = null;
    };
  }, [actions, target]);
  return null;
}

/**
 * Runtime shell for two independent optimizations:
 *
 * - optimized modes stop publishing a live whole-document outline;
 * - safely expressible Tiptap snapshots use the confirmed Block Patch V1 endpoint.
 *
 * The patch path is deliberately narrow, see useBlockPatchSaves: everything it cannot express or
 * confirm is saved as a whole document, where the version check and the queue take care of
 * conflicts and lost answers.
 */
const TiptapEditorRuntime = forwardRef<NoteEditorHandle, RuntimeTiptapEditorProps>(
  function TiptapEditorRuntime(props, ref) {
    const baseRef = useRef<NoteEditorHandle | null>(null);
    const appActionsRef = useRef<AppActions | null>(null);
    const propsRef = useRef(props);
    propsRef.current = props;
    const subdocumentVersionRef = useRef({ noteId: props.note.id, version: props.note.version });
    if (subdocumentVersionRef.current.noteId !== props.note.id) {
      subdocumentVersionRef.current = { noteId: props.note.id, version: props.note.version };
    } else if (props.note.version > subdocumentVersionRef.current.version) {
      subdocumentVersionRef.current.version = props.note.version;
    }

    const runtimeState = useSyncExternalStore(
      subscribeEditorRuntime,
      getActiveEditorRuntimeState,
      getActiveEditorRuntimeState,
    );
    const runtimeBelongsToNote = runtimeState.noteId === props.note.id;
    const decision = runtimeState.decision;
    // Split/public editors may coexist with the active optimized editor. Only the note that owns
    // the runtime decision may inherit its outline and persistence degradation policy.
    const publishRealtimeOutline = !runtimeBelongsToNote
      || shouldPublishRealtimeTiptapOutline(decision);
    // 块级保存和分窗编辑都把结果写进 activeNote，不拥有它的实例（分屏副栏）不能启用。
    const ownsActiveNote = props.ownsActiveNote !== false;
    const blockPatchEnabled = ownsActiveNote && !isAndroidNativeRuntime() && runtimeBelongsToNote && resolveTiptapBlockPatchEnabled({
      mode: decision.mode,
      override: readBlockPatchOverride(),
      editable: props.editable !== false,
      isGuest: props.isGuest === true,
      presentationMode: props.presentationMode === true,
      contentFormat: props.note.contentFormat || "tiptap-json",
    });
    const { save, discard } = useBlockPatchSaves({
      note: props.note,
      enabled: blockPatchEnabled,
      onUpdate: props.onUpdate,
      editorRef: baseRef,
      actionsRef: appActionsRef,
      plan: planBlockSave,
    });
    const [windowingFallback, setWindowingFallback] = React.useState<{
      noteId: string;
      snapshot?: { content: string; contentText: string };
    } | null>(null);
    const windowingEnabled = ownsActiveNote && !isAndroidNativeRuntime() && windowingFallback?.noteId !== props.note.id
      && runtimeBelongsToNote
      && decision.mode !== "normal"
      && isTiptapSubdocumentWindowingEnabled();

    useImperativeHandle(ref, () => ({
      flushSave: () => baseRef.current?.flushSave(),
      discardPending: () => { discard(); baseRef.current?.discardPending?.(); },
      getSnapshot: () => baseRef.current?.getSnapshot?.() ?? null,
      getAgentSelection: () => baseRef.current?.getAgentSelection?.() || "",
      applyAgentEdits: (original, edits, provenance) => baseRef.current?.applyAgentEdits?.(original, edits, provenance) ?? false,
      acknowledgeSave: (ack) => baseRef.current?.acknowledgeSave?.(ack),
      isReady: () => baseRef.current?.isReady?.() ?? Boolean(baseRef.current),
      insertMarkdownAtCursor: (markdown) => baseRef.current?.insertMarkdownAtCursor?.(markdown) ?? false,
      replaceSelectionWithMarkdown: (markdown) => baseRef.current?.replaceSelectionWithMarkdown?.(markdown) ?? false,
      insertMarkdownAfterSelection: (markdown) => baseRef.current?.insertMarkdownAfterSelection?.(markdown) ?? false,
      prependMarkdown: (markdown) => baseRef.current?.prependMarkdown?.(markdown) ?? false,
      appendMarkdown: (markdown) => baseRef.current?.appendMarkdown?.(markdown) ?? false,
      undoLastEdit: () => baseRef.current?.undoLastEdit?.() ?? false,
      getCurrentSection: () => baseRef.current?.getCurrentSection?.() ?? null,
      scrollToText: (snippet) => baseRef.current?.scrollToText?.(snippet) ?? false,
      applyCjkTypography: (action) => baseRef.current?.applyCjkTypography?.(action) ?? false,
      getDocumentLines: () => baseRef.current?.getDocumentLines?.() ?? null,
      revealLineRange: (range) => baseRef.current?.revealLineRange?.(range) ?? false,
      applyLineEdits: (edits) => baseRef.current?.applyLineEdits?.(edits) ?? false,
    }), [discard]);

    useEffect(() => {
      if (!publishRealtimeOutline) props.onHeadingsChange?.([]);
    }, [props.note.id, props.onHeadingsChange, publishRealtimeOutline]);

    const applySubdocumentCommit = useCallback((result: YjsSubdocumentUpdateResult) => {
      const current = propsRef.current.note;
      const tracked = subdocumentVersionRef.current;
      const actions = appActionsRef.current;
      if (!actions || tracked.noteId !== current.id || result.version <= tracked.version) return;
      tracked.version = result.version;
      const updatedAt = new Date().toISOString();
      const updated: Note = {
        ...current,
        content: result.content,
        contentText: result.contentText,
        version: result.version,
        updatedAt,
      };
      actions.updateActiveNote(updated);
      actions.updateNoteInList({
        id: updated.id,
        title: updated.title,
        contentText: updated.contentText,
        updatedAt: updated.updatedAt,
        version: updated.version,
        notebookId: updated.notebookId,
        workspaceId: updated.workspaceId,
      } as any);
      actions.updateNoteTab({
        id: updated.id,
        title: updated.title,
        updatedAt: updated.updatedAt,
        contentFormat: updated.contentFormat,
        isLocked: updated.isLocked,
        isTrashed: updated.isTrashed,
        notebookId: updated.notebookId,
      });
      actions.setSyncStatus("saved");
      actions.setLastSynced(updatedAt);
      try { clearDraft(updated.id); } catch { /* ignore */ }
    }, []);

    const viewportCssOptimized = runtimeBelongsToNote
      && (decision.mode === "viewport-optimized" || decision.mode === "lightweight-edit");

    return (
      <>
        {(blockPatchEnabled || windowingEnabled) && <BlockPatchAppActionsBridge target={appActionsRef} />}
        {windowingEnabled ? (
          <WindowedTiptapEditor
            {...props}
            ref={baseRef}
            onUpdate={save}
            onFallback={(reason, snapshot) => {
              console.warn("[tiptap-windowing] fallback to monolithic editor", reason);
              setWindowingFallback({ noteId: props.note.id, snapshot });
            }}
            onSubdocumentCommit={applySubdocumentCommit}
            onHeadingsChange={publishRealtimeOutline ? props.onHeadingsChange : undefined}
          />
        ) : (
          <div className={viewportCssOptimized ? "contents nowen-tiptap-viewport-opt" : "contents"}>
            <BaseTiptapEditor
              {...props}
              note={windowingFallback?.noteId === props.note.id && windowingFallback.snapshot
                ? {
                    ...props.note,
                    content: windowingFallback.snapshot.content,
                    contentText: windowingFallback.snapshot.contentText,
                  }
                : props.note}
              ref={baseRef}
              onUpdate={save}
              onHeadingsChange={publishRealtimeOutline ? props.onHeadingsChange : undefined}
            />
          </div>
        )}
      </>
    );
  },
);

TiptapEditorRuntime.displayName = "TiptapEditorRuntime";

export default TiptapEditorRuntime;
