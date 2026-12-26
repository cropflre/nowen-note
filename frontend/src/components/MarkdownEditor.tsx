import React, { forwardRef, useCallback, useEffect, useMemo, useRef } from "react";
import LargeMarkdownSafeEditor from "@/components/LargeMarkdownSafeEditor";
import LargeRichTextSafeViewer from "@/components/LargeRichTextSafeViewer";
import MarkdownEditorImpl from "@/components/MarkdownEditorImpl";
import type { NoteEditorHandle, NoteEditorHeading, NoteEditorProps } from "@/components/editors/types";
import { useBlockPatchSaves } from "@/components/editors/useBlockPatchSaves";
import { normalizeToMarkdown } from "@/lib/contentFormat";
import { shouldUseLargeMarkdownOptimizedMode } from "@/lib/largeMarkdownSafety";
import { isLargeRichTextSafeNote } from "@/lib/largeRichTextSafeMode";
import { mergeMarkdownEditorHeadings } from "@/lib/markdownEditorOutline";
import { patchMarkdownBlocks } from "@/lib/blockPatchApi";
import { planMarkdownBlockPatch } from "@/lib/markdownBlockPatchPlanner";
import type { SendBlockPatch } from "@/lib/noteBlockSave";
import { useAppActions } from "@/store/AppContext";
import { isAndroidNativeRuntime } from "@/lib/mobileLocalMode";

type AppActions = ReturnType<typeof useAppActions>;

function MarkdownPatchAppActionsBridge({ target }: { target: React.MutableRefObject<AppActions | null> }) {
  const actions = useAppActions();
  useEffect(() => {
    target.current = actions;
    return () => { if (target.current === actions) target.current = null; };
  }, [actions, target]);
  return null;
}

function planBlockSave(base: string, next: string): SendBlockPatch | null {
  const plan = planMarkdownBlockPatch(base, next);
  return plan && ((noteId, request) => patchMarkdownBlocks(noteId, { ...request, operations: plan.operations }));
}

export {
  normalizeFormatHeadingLevel,
} from "@/components/MarkdownEditorImpl";
export type { HeadingItem } from "@/components/MarkdownEditorImpl";

interface MarkdownEditorProps extends NoteEditorProps {
  onAIAssistant?: () => void;
  canSplitDocument?: boolean;
  onSplitDocument?: () => void;
}

/**
 * Public Markdown editor adapter.
 *
 * Small notes use the complete editor with live preview. Medium and large Markdown documents use
 * the worker-backed CodeMirror viewport editor. Extreme rich-text payloads routed through this
 * adapter continue to use the emergency read-only viewer before Tiptap/Y.js are mounted.
 */
const MarkdownEditor = forwardRef<NoteEditorHandle, MarkdownEditorProps>(
  function MarkdownEditor(props, forwardedRef) {
    const innerRef = useRef<NoteEditorHandle | null>(null);
    const appActionsRef = useRef<AppActions | null>(null);
    const { note, onHeadingsChange } = props;
    const richTextSafeMode = isLargeRichTextSafeNote(note);

    // Historical Tiptap JSON is commonly serialized as one compact line. Classify the normalized
    // Markdown instead of the raw storage string, otherwise an ordinary rich-text note would be
    // mistaken for a pathological long-line Markdown document. Emergency rich text must skip the
    // conversion completely so the pre-mount safety boundary remains intact.
    const normalizedMarkdown = useMemo(
      () => richTextSafeMode ? "" : normalizeToMarkdown(note.content, note.contentText, note.contentFormat),
      [note.content, note.contentText, note.contentFormat, richTextSafeMode],
    );
    const optimizedMode = useMemo(
      () => !richTextSafeMode && shouldUseLargeMarkdownOptimizedMode(normalizedMarkdown),
      [normalizedMarkdown, richTextSafeMode],
    );
    const blockPatchEnabled = props.ownsActiveNote !== false
      && !richTextSafeMode && !isAndroidNativeRuntime() && note.contentFormat === "markdown"
      && props.editable !== false
      && props.isGuest !== true
      && !props.yDoc;

    const { save, discard } = useBlockPatchSaves({
      note,
      enabled: blockPatchEnabled,
      onUpdate: props.onUpdate,
      editorRef: innerRef,
      actionsRef: appActionsRef,
      plan: planBlockSave,
    });

    const assignRef = useCallback((inner: NoteEditorHandle | null) => {
      const handle = inner && { ...inner, discardPending: () => { discard(); inner.discardPending?.(); } };
      innerRef.current = handle;
      if (typeof forwardedRef === "function") {
        forwardedRef(handle);
      } else if (forwardedRef) {
        forwardedRef.current = handle;
      }
    }, [discard, forwardedRef]);

    const handleHeadingsChange = useCallback((headings: NoteEditorHeading[]) => {
      if (!onHeadingsChange) return;
      const markdown = innerRef.current?.getSnapshot?.()?.content ?? normalizedMarkdown;
      onHeadingsChange(mergeMarkdownEditorHeadings(headings, markdown));
    }, [normalizedMarkdown, onHeadingsChange]);

    const runtimeProps = { ...props, onUpdate: save };

    if (richTextSafeMode) {
      return (
        <>
          {blockPatchEnabled && <MarkdownPatchAppActionsBridge target={appActionsRef} />}
          <LargeRichTextSafeViewer
            {...runtimeProps}
            ref={assignRef}
            onHeadingsChange={onHeadingsChange}
          />
        </>
      );
    }

    if (optimizedMode) {
      return (
        <>
          {blockPatchEnabled && <MarkdownPatchAppActionsBridge target={appActionsRef} />}
          <LargeMarkdownSafeEditor
            {...runtimeProps}
            ref={assignRef}
            onHeadingsChange={onHeadingsChange}
          />
        </>
      );
    }

    return (
      <>
        {blockPatchEnabled && <MarkdownPatchAppActionsBridge target={appActionsRef} />}
        <MarkdownEditorImpl
          {...runtimeProps}
          ref={assignRef}
          onHeadingsChange={onHeadingsChange ? handleHeadingsChange : undefined}
        />
      </>
    );
  },
);

MarkdownEditor.displayName = "MarkdownEditor";

export default MarkdownEditor;
