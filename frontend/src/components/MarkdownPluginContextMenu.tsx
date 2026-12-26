import React, { useImperativeHandle, useState } from "react";
import type { EditorView } from "@codemirror/view";
import { ClipboardPaste, Copy, Scissors } from "lucide-react";
import { useTranslation } from "react-i18next";
import { pluginContextMenuItems } from "@/components/PluginSlotRenderer";
import { useContextMenu } from "@/hooks/useContextMenu";
import { copyText } from "@/lib/clipboard";
import { readClipboardText } from "@/lib/clipboardRead";
import { readEditorExperiencePrefs } from "@/lib/editorExperiencePreferences";
import { lazyDialog } from "@/lib/lazyDialog";
import { projectMarkdownForUser } from "@/lib/markdownUserContent";
import { toast } from "@/lib/toast";
import { getHostContextState, runPluginMenuAction, usePluginSlots } from "@/lib/unrestrictedPluginHost";

// The shared menu brings the export code with it, which the editor does not need until someone opens this.
const ContextMenu = lazyDialog(() => import("@/components/ContextMenu"));

export interface MarkdownPluginContextMenuHandle {
  /** True when the menu takes the event; false leaves it to the browser's own menu. */
  open(event: MouseEvent, view: EditorView): boolean;
}

function editorContext({ state }: EditorView) {
  const { from, to } = state.selection.main;
  return { noteId: getHostContextState().activeNoteId, selectionText: projectMarkdownForUser(state.sliceDoc(from, to)), from, to };
}

/** The Markdown editor has no context menu of its own, so this one appears only while a plugin has something to add to it. */
const MarkdownPluginContextMenu = React.forwardRef<MarkdownPluginContextMenuHandle>(function MarkdownPluginContextMenu(_props, ref) {
  const { t } = useTranslation();
  const { contextMenuItems } = usePluginSlots();
  const { menu, menuRef, openMenuAt, closeMenu } = useContextMenu();
  const [view, setView] = useState<EditorView | null>(null);

  useImperativeHandle(ref, () => ({
    open(event, target) {
      if (event.shiftKey || !readEditorExperiencePrefs().enableEditorContextMenu) return false;
      if (!pluginContextMenuItems("editor", editorContext(target), contextMenuItems).length) return false;
      event.preventDefault();
      setView(target);
      openMenuAt(event.clientX, event.clientY, "markdown-editor");
      return true;
    },
  }), [contextMenuItems, openMenuAt]);

  if (!menu.isOpen || !view) return null;
  const context = editorContext(view);
  const doc = view.state.doc;
  const replaceSelection = (text: string, userEvent: string) => {
    view.dispatch(view.state.replaceSelection(text), { userEvent, scrollIntoView: true });
  };
  const onAction = async (action: string) => {
    closeMenu();
    view.focus();
    if (runPluginMenuAction(action, context)) return;
    if (action === "paste") {
      try { replaceSelection(await readClipboardText(), "input.paste"); }
      catch { toast.error(t("markdownPluginMenu.pasteBlocked")); }
    } else if (!await copyText(context.selectionText)) toast.error(t("common.copyFailed"));
    else if (action === "cut" && view.state.doc === doc) {
      view.dispatch({ changes: { from: context.from, to: context.to }, userEvent: "delete.cut" });
    }
  };
  return <ContextMenu {...menu} menuRef={menuRef} onClose={closeMenu} onAction={(action) => { void onAction(action); }} items={[
    { id: "cut", label: t("slash.actionCut"), icon: <Scissors size={14} />, disabled: !context.selectionText },
    { id: "copy", label: t("slash.actionCopy"), icon: <Copy size={14} />, disabled: !context.selectionText },
    { id: "paste", label: t("slash.actionPaste"), icon: <ClipboardPaste size={14} /> },
    ...pluginContextMenuItems("editor", context, contextMenuItems),
  ]} />;
});

export default MarkdownPluginContextMenu;
