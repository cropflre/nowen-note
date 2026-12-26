import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/react";
import {
  Bold,
  CheckSquare,
  ChevronRight,
  ClipboardPaste,
  Code,
  Copy,
  Eraser,
  GripVertical,
  ImagePlus,
  Italic,
  LayoutPanelTop,
  Link as LinkIcon,
  MessageSquareQuote,
  Plus,
  Scissors,
  Sparkles,
  Strikethrough,
  Trash2,
  Underline as UnderlineIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import {
  addBlockBelow,
  convertBlock,
  copyBlock,
  cutBlock,
  deleteBlock,
  pasteBlock,
  type AddBelowType,
  type BlockTarget,
} from "./blockMenuActions";
import { useEditorExperiencePrefs } from "@/lib/editorExperiencePreferences";
import { pasteFromClipboard } from "@/lib/clipboardRead";
import { toast } from "@/lib/toast";
import { PluginIcon } from "@/components/PluginSlotRenderer";
import { getHostContextState, pluginMenuEntries, runPluginCallback, usePluginSlots } from "@/lib/unrestrictedPluginHost";
import { cn } from "@/lib/utils";

export interface RichTextContextMenuState {
  open: boolean;
  top: number;
  left: number;
  blockPos: number;
}

interface RichTextContextMenuProps {
  editor: Editor;
  state: RichTextContextMenuState;
  editable: boolean;
  isGuest: boolean;
  isTrashed: boolean;
  aiAvailable: boolean;
  onClose: () => void;
  onCopySelection: () => Promise<void>;
  onSelectAll: () => void;
  onOpenLinkEditor: () => void;
  onInsertImage: () => void;
  onInsertTextBox: () => void;
  onForwardToDiary?: () => void;
}

const BLOCK_TARGETS: { key: string; target: BlockTarget; insert: AddBelowType }[] = [
  { key: "paragraph", target: { type: "paragraph" }, insert: "paragraph" },
  { key: "heading1", target: { type: "heading", level: 1 }, insert: "heading1" },
  { key: "heading2", target: { type: "heading", level: 2 }, insert: "heading2" },
  { key: "heading3", target: { type: "heading", level: 3 }, insert: "heading3" },
  { key: "bulletList", target: { type: "bulletList" }, insert: "bulletList" },
  { key: "orderedList", target: { type: "orderedList" }, insert: "orderedList" },
  { key: "taskList", target: { type: "taskList" }, insert: "taskList" },
  { key: "blockquote", target: { type: "blockquote" }, insert: "blockquote" },
  { key: "codeBlock", target: { type: "codeBlock" }, insert: "codeBlock" },
  { key: "callout", target: { type: "callout" }, insert: "callout" },
  { key: "textBox", target: { type: "textBox" }, insert: "textBox" },
  { key: "columns", target: { type: "columns" }, insert: "columns" },
];

/**
 * Windows 10 风格竖向编辑器右键菜单（Issue #953）：
 * - 整合剪贴板、文本格式、插入（含文本框/图片）与完整块操作（替代行首 6 个点）；
 * - 严格尊重 hiddenSelectionMenuGroups 与 aiAvailable 开关；
 * - 按住 Shift + 右键可随时放行系统原生菜单。
 */
export default function RichTextContextMenu({
  editor,
  state,
  editable,
  isGuest,
  isTrashed,
  aiAvailable,
  onClose,
  onCopySelection,
  onSelectAll,
  onOpenLinkEditor,
  onInsertImage,
  onInsertTextBox,
  onForwardToDiary,
}: RichTextContextMenuProps) {
  const { t } = useTranslation();
  const { prefs, updatePrefs } = useEditorExperiencePrefs();
  const popupRef = useRef<HTMLDivElement>(null);
  const [subPanel, setSubPanel] = useState<"main" | "convert" | "insert">("main");
  const { contextMenuItems: pluginMenuItems } = usePluginSlots();

  useMobileBackClose(state.open, () => { if (subPanel === "main") onClose(); else setSubPanel("main"); });

  useEffect(() => {
    if (!state.open) {
      setSubPanel("main");
      return;
    }
    const onDown = (event: MouseEvent) => {
      if (!popupRef.current?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    const onScroll = (event: Event) => {
      if (!popupRef.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onClose);
    };
  }, [state.open, onClose]);

  if (!state.open || !editable) return null;

  const hidden = new Set(prefs.hiddenSelectionMenuGroups);
  const hasSelection = !editor.state.selection.empty;
  const menuWidth = 224;
  const menuLeft = Math.max(8, Math.min(state.left, window.innerWidth - menuWidth - 8));
  const menuTop = Math.max(8, Math.min(state.top, window.innerHeight - 380));

  const itemClass =
    "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-xs text-tx-primary transition-colors hover:bg-app-hover disabled:opacity-40";
  const dividerClass = "my-1 h-px bg-app-border/70";

  /** 与快捷键走同一条路：图片、表格和格式一起进剪贴板，放不进去就不删除。 */
  const toClipboard = (action: "copy" | "cut") => {
    onClose();
    editor.view.focus();
    try { return document.execCommand(action); } catch { return false; }
  };

  const handlePaste = async () => {
    onClose();
    editor.view.focus();
    if (!await pasteFromClipboard(editor.view.dom)) toast.info(t("editorExperience.pasteShortcutHint"));
  };

  const runBlockAction = async (action: "copy" | "cut" | "paste" | "delete") => {
    const pos = state.blockPos;
    onClose();
    if (action === "delete") {
      deleteBlock(editor, pos);
      return;
    }
    const ok = await (action === "copy"
      ? copyBlock(editor, pos)
      : action === "cut"
        ? cutBlock(editor, pos)
        : pasteBlock(editor, pos));
    if (!ok) toast.error(t(`richText.${action}Failed`));
  };

  return createPortal(
    <div
      ref={popupRef}
      role="menu"
      aria-label={t("editorExperience.contextMenuTitle")}
      className="fixed z-[90] w-56 overflow-y-auto rounded-xl border border-app-border bg-app-elevated/98 p-1.5 shadow-2xl backdrop-blur-md"
      style={{
        top: menuTop,
        left: menuLeft,
        maxHeight: `min(460px, calc(100dvh - ${menuTop + 8}px))`,
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      {subPanel !== "main" ? (
        <>
          <button type="button" className={cn(itemClass, "font-medium text-tx-secondary")} onClick={() => setSubPanel("main")}>
            ← {t("common.back")}
          </button>
          <div className={dividerClass} />
          {BLOCK_TARGETS.map(({ key, target, insert }) => (
            <button
              key={key}
              type="button"
              role="menuitem"
              className={itemClass}
              onClick={() => {
                if (subPanel === "convert") {
                  if (!convertBlock(editor, target, state.blockPos)) {
                    toast.error(t("richText.convertUnsupported"));
                  }
                } else {
                  addBlockBelow(editor, insert, state.blockPos);
                }
                onClose();
                editor.commands.focus();
              }}
            >
              <span>{t(`slash.convert.${key}`)}</span>
            </button>
          ))}
        </>
      ) : (
        <>
          {!hidden.has("clipboard") && (
            <>
              <button type="button" role="menuitem" disabled={!hasSelection} className={itemClass} onClick={() => { if (!toClipboard("cut")) toast.info(t("tiptap.copySelectionFail")); }}>
                <Scissors size={14} className="text-tx-secondary" />
                <span className="flex-1">{t("common.cut", { defaultValue: "剪切" })}</span>
                <span className="text-[10px] text-tx-tertiary">Ctrl+X</span>
              </button>
              <button type="button" role="menuitem" disabled={!hasSelection} className={itemClass} onClick={() => { if (toClipboard("copy")) toast.success(t("tiptap.copySelectionText")); else void onCopySelection(); }}>
                <Copy size={14} className="text-tx-secondary" />
                <span className="flex-1">{t("common.copy", { defaultValue: "复制" })}</span>
                <span className="text-[10px] text-tx-tertiary">Ctrl+C</span>
              </button>
              <button type="button" role="menuitem" className={itemClass} onClick={() => void handlePaste()}>
                <ClipboardPaste size={14} className="text-tx-secondary" />
                <span className="flex-1">{t("common.paste", { defaultValue: "粘贴" })}</span>
                <span className="text-[10px] text-tx-tertiary">Ctrl+V</span>
              </button>
              <button type="button" role="menuitem" className={itemClass} onClick={() => { onClose(); onSelectAll(); }}>
                <CheckSquare size={14} className="text-tx-secondary" />
                <span className="flex-1">{t("tiptap.selectAllText")}</span>
                <span className="text-[10px] text-tx-tertiary">Ctrl+A</span>
              </button>
              <div className={dividerClass} />
            </>
          )}

          {!hidden.has("format") && hasSelection && (
            <>
              <button type="button" role="menuitem" className={itemClass} onClick={() => { editor.chain().focus().toggleBold().run(); onClose(); }}>
                <Bold size={14} className={cn(editor.isActive("bold") ? "text-accent-primary" : "text-tx-secondary")} />
                <span>{t("tiptap.bold")}</span>
              </button>
              <button type="button" role="menuitem" className={itemClass} onClick={() => { editor.chain().focus().toggleItalic().run(); onClose(); }}>
                <Italic size={14} className={cn(editor.isActive("italic") ? "text-accent-primary" : "text-tx-secondary")} />
                <span>{t("tiptap.italic")}</span>
              </button>
              <button type="button" role="menuitem" className={itemClass} onClick={() => { editor.chain().focus().toggleUnderline().run(); onClose(); }}>
                <UnderlineIcon size={14} className={cn(editor.isActive("underline") ? "text-accent-primary" : "text-tx-secondary")} />
                <span>{t("tiptap.underline")}</span>
              </button>
              <button type="button" role="menuitem" className={itemClass} onClick={() => { editor.chain().focus().toggleStrike().run(); onClose(); }}>
                <Strikethrough size={14} className={cn(editor.isActive("strike") ? "text-accent-primary" : "text-tx-secondary")} />
                <span>{t("tiptap.strikethrough")}</span>
              </button>
              <button type="button" role="menuitem" className={itemClass} onClick={() => { editor.chain().focus().toggleCode().run(); onClose(); }}>
                <Code size={14} className={cn(editor.isActive("code") ? "text-accent-primary" : "text-tx-secondary")} />
                <span>{t("tiptap.inlineCode")}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className={itemClass}
                onClick={() => {
                  editor
                    .chain()
                    .focus()
                    .unsetMark("textStyle")
                    .unsetMark("highlight")
                    .unsetMark("bold")
                    .unsetMark("italic")
                    .unsetMark("underline")
                    .unsetMark("strike")
                    .unsetMark("code")
                    .run();
                  onClose();
                }}
              >
                <Eraser size={14} className="text-tx-secondary" />
                <span>{t("tiptap.clearFormat")}</span>
              </button>
              <div className={dividerClass} />
            </>
          )}

          {!hidden.has("codeLink") && (
            <>
              <button type="button" role="menuitem" className={itemClass} onClick={() => { onClose(); onOpenLinkEditor(); }}>
                <LinkIcon size={14} className="text-tx-secondary" />
                <span>{t("tiptap.link")}</span>
              </button>
              <button type="button" role="menuitem" className={itemClass} onClick={() => { onClose(); onInsertTextBox(); }}>
                <LayoutPanelTop size={14} className="text-tx-secondary" />
                <span>{t("richText.insertTextBox")}</span>
              </button>
              <button type="button" role="menuitem" className={itemClass} onClick={() => { onClose(); onInsertImage(); }}>
                <ImagePlus size={14} className="text-tx-secondary" />
                <span>{t("tiptap.insertImage")}</span>
              </button>
              <div className={dividerClass} />
            </>
          )}

          {!hidden.has("block") && (
            <>
              <button type="button" role="menuitem" className={itemClass} onClick={() => setSubPanel("convert")}>
                <GripVertical size={14} className="text-tx-secondary" />
                <span className="flex-1">{t("slash.convertTitle")}</span>
                <ChevronRight size={13} className="text-tx-tertiary" />
              </button>
              <button type="button" role="menuitem" className={itemClass} onClick={() => setSubPanel("insert")}>
                <Plus size={14} className="text-tx-secondary" />
                <span className="flex-1">{t("slash.actionAddBelow")}</span>
                <ChevronRight size={13} className="text-tx-tertiary" />
              </button>
              <button type="button" role="menuitem" className={itemClass} onClick={() => void runBlockAction("copy")}>
                <Copy size={14} className="text-tx-secondary" />
                <span>{t("slash.actionCopy")}</span>
              </button>
              <button type="button" role="menuitem" className={itemClass} onClick={() => void runBlockAction("cut")}>
                <Scissors size={14} className="text-tx-secondary" />
                <span>{t("slash.actionCut")}</span>
              </button>
              <button type="button" role="menuitem" className={itemClass} onClick={() => void runBlockAction("paste")}>
                <ClipboardPaste size={14} className="text-tx-secondary" />
                <span>{t("slash.actionPaste")}</span>
              </button>
              <button type="button" role="menuitem" className={cn(itemClass, "text-red-500 hover:bg-red-500/10")} onClick={() => void runBlockAction("delete")}>
                <Trash2 size={14} />
                <span>{t("slash.actionDelete")}</span>
              </button>
              <div className={dividerClass} />
            </>
          )}

          {hasSelection && !isGuest && !isTrashed && !hidden.has("capture") && onForwardToDiary && (
            <>
              <button
                type="button"
                role="menuitem"
                className={itemClass}
                onClick={() => {
                  onClose();
                  onForwardToDiary();
                }}
              >
                <MessageSquareQuote size={14} className="text-emerald-500" />
                <span>{t("tiptap.forwardToDiary", { defaultValue: "转发到说说" })}</span>
              </button>
              <div className={dividerClass} />
            </>
          )}

          {aiAvailable && !isGuest && !isTrashed && !hidden.has("ai") && (
            <>
              <button
                type="button"
                role="menuitem"
                className={cn(itemClass, "text-indigo-600 dark:text-indigo-300")}
                onClick={() => {
                  onClose();
                  window.dispatchEvent(new CustomEvent("nowen:open-editor-agent", { detail: { focusInput: true } }));
                }}
              >
                <Sparkles size={14} />
                <span>{t("tiptap.askAi")}</span>
              </button>
              <div className={dividerClass} />
            </>
          )}

          {(() => {
            const { from, to } = editor.state.selection;
            const pluginContext = { noteId: getHostContextState().activeNoteId, selectionText: editor.state.doc.textBetween(from, to, "\n"), from, to };
            const entries = pluginMenuEntries(pluginMenuItems, "editor", pluginContext);
            return entries.length > 0 && <>
              {entries.map((entry) => (
                <button key={entry.key} type="button" role="menuitem" className={itemClass}
                  onClick={() => { onClose(); runPluginCallback(entry.pluginId, "菜单命令", () => entry.onClick(pluginContext)); }}>
                  <PluginIcon icon={entry.icon} size={14} />
                  <span>{entry.label}</span>
                </button>
              ))}
              <div className={dividerClass} />
            </>;
          })()}

          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[11px] text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary"
            onClick={() => {
              updatePrefs({ showBlockHandle: !prefs.showBlockHandle });
              onClose();
            }}
          >
            <span>{prefs.showBlockHandle ? t("editorExperience.hideBlockHandleQuick") : t("editorExperience.showBlockHandleQuick")}</span>
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}
