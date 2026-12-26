import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { useTranslation } from "react-i18next";
import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { EmptyEditorPlaceholder } from "./extensions/EmptyEditorPlaceholder";
import Underline from "@tiptap/extension-underline";
import Highlight from "@tiptap/extension-highlight";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table, TableCell, TableHeader } from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  CheckSquare,
  Contrast,
  Download,
  FileType2,
  Highlighter,
  Image as ImageIcon,
  IndentIncrease,
  Italic,
  List,
  ListOrdered,
  Loader2,
  Palette,
  Printer,
  Redo2,
  RemoveFormatting,
  Scissors,
  Settings2,
  Strikethrough,
  Table2,
  Underline as UnderlineIcon,
  Undo2,
  Upload,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

import type {
  NoteEditorHandle,
  NoteEditorHeading,
  NoteEditorProps,
} from "@/components/editors/types";
import { useFlushOnUnmount } from "@/components/editors/useFlushOnUnmount";
import { useNarrowEditor } from "@/components/editors/useNarrowEditor";
import { TableRowWithHeight } from "@/components/extensions/TableRowResizable";
import { SoftKeyboardExtension } from "@/components/extensions/SoftKeyboardExtension";
import {
  DEFAULT_WORD_PAGE_SETUP,
  WordImage,
  normalizeWordPageSetup,
  resolvePaperDimensionsPt,
  type WordOrientation,
  type WordPageSetupAttrs,
  type WordPaperSize,
} from "@/components/extensions/WordDocumentExtensions";
import {
  COLOR_PRESETS,
  HIGHLIGHT_PRESETS,
  TextStyleKit,
} from "@/components/FontSizeExtension";
import { SearchReplacePanel, createSearchReplaceExtension } from "@/components/SearchReplacePanel";
import { confirm } from "@/components/ui/confirm";
import { api } from "@/lib/api";
import { consumeSearchLocate, subscribeSearchLocate } from "@/lib/searchLocate";
import { IndentExtension } from "@/lib/codeBlockIndent";
import { detectFormat, markdownToTiptapJSON } from "@/lib/contentFormat";
import { stabilizeNoteContentForPersistence } from "@/lib/noteContentPersistence";
import { getRichTextExtensions } from "@/lib/richTextExtensions";
import { isShortcutForOthers } from "@/lib/shortcutOwner";
import { repairTiptapJson } from "@/lib/tiptapSchemaRepair";
import {
  shouldEmitTitleUpdate,
  shouldSkipTitleChange,
  shouldSyncTitleValue,
} from "@/lib/titleIme";
import { applyTiptapLineEdits, readTiptapLines, revealTiptapLines, watchTiptapContent } from "@/lib/tiptapLineEdits";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import "./WordDocumentEditor.css";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

const PT_TO_PX = 96 / 72;
const SAVE_DEBOUNCE_MS = 650;
const ZOOM_STEPS = [0.75, 0.9, 1, 1.15, 1.25, 1.5, 1.75, 2];
const HIGH_CONTRAST_LS_KEY = "nowen.word_editor.high_contrast";

const FONT_FAMILIES = [
  { label: "wordEditorUi.font", value: "" },
  { label: "wordEditorUi.fontYahei", value: "Microsoft YaHei" },
  { label: "wordEditorUi.fontSong", value: "SimSun" },
  { label: "wordEditorUi.fontHei", value: "SimHei" },
  { label: "wordEditorUi.fontKai", value: "KaiTi" },
  { label: "wordEditorUi.fontNoto", value: "Noto Sans SC" },
  { label: "Times New Roman", value: "Times New Roman" },
  { label: "Arial", value: "Arial" },
  { label: "Consolas", value: "Consolas" },
];

const WORD_FONT_SIZES = [
  { label: "wordEditorUi.fontSize", value: "" },
  { label: "wordEditorUi.size10", value: "10px" },
  { label: "wordEditorUi.size12", value: "12px" },
  { label: "wordEditorUi.size14", value: "14px" },
  { label: "wordEditorUi.size16", value: "16px" },
  { label: "wordEditorUi.size19", value: "19px" },
  { label: "wordEditorUi.size20", value: "20px" },
  { label: "wordEditorUi.size22", value: "22px" },
  { label: "wordEditorUi.size29", value: "29px" },
  { label: "wordEditorUi.size35", value: "35px" },
];

const LINE_HEIGHT_OPTIONS = [
  { label: "wordEditorUi.lineSpacing", value: "" },
  { label: "wordEditorUi.line1", value: "1" },
  { label: "wordEditorUi.line115", value: "1.15" },
  { label: "wordEditorUi.line15", value: "1.5" },
  { label: "wordEditorUi.line175", value: "1.75" },
  { label: "wordEditorUi.line2", value: "2" },
];

const MARGIN_PRESETS = [
  { label: "wordEditorUi.marginNormal", top: 72, right: 72, bottom: 72, left: 72 },
  { label: "wordEditorUi.marginModerate", top: 72, right: 54, bottom: 72, left: 54 },
  { label: "wordEditorUi.marginNarrow", top: 36, right: 36, bottom: 36, left: 36 },
  { label: "wordEditorUi.marginWide", top: 72, right: 96, bottom: 72, left: 96 },
];

function parseInitialWordContent(raw: string | null | undefined): Record<string, unknown> {
  const fallback = {
    type: "doc",
    content: [
      { type: "wordPageSetup", attrs: { ...DEFAULT_WORD_PAGE_SETUP } },
      { type: "paragraph" },
    ],
  };
  if (!raw || raw.trim() === "" || raw.trim() === "{}") return fallback;
  try {
    const parsed = detectFormat(raw) === "md" ? markdownToTiptapJSON(raw) : JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || (parsed as { type?: unknown }).type !== "doc") {
      return fallback;
    }
    const repaired = repairTiptapJson(parsed) as { type?: string; content?: Array<Record<string, unknown>> };
    const content = Array.isArray(repaired?.content) ? [...repaired.content] : [];
    const hasSetup = content.some((n) => n?.type === "wordPageSetup");
    if (!hasSetup) {
      content.unshift({ type: "wordPageSetup", attrs: { ...DEFAULT_WORD_PAGE_SETUP } });
    }
    // 与 StarterKit 的 TrailingNode 一致，避免首次移动光标时补段落并触发保存。
    if (content.at(-1)?.type !== "paragraph") {
      content.push({ type: "paragraph" });
    }
    return { type: "doc", content };
  } catch {
    return {
      type: "doc",
      content: [
        { type: "wordPageSetup", attrs: { ...DEFAULT_WORD_PAGE_SETUP } },
        { type: "paragraph", content: [{ type: "text", text: raw }] },
      ],
    };
  }
}

function extractPageSetupFromDoc(doc: { content?: Array<{ type?: string; attrs?: Record<string, unknown> }> } | null | undefined): WordPageSetupAttrs {
  const setupNode = doc?.content?.find((node) => node?.type === "wordPageSetup");
  return normalizeWordPageSetup(setupNode?.attrs);
}

function countStats(text: string, docJson: { content?: Array<{ type?: string }> } | null | undefined): {
  chars: number;
  paragraphs: number;
  pages: number;
} {
  const clean = text.replace(/\s+/g, "");
  const nodes = Array.isArray(docJson?.content) ? docJson.content : [];
  let paragraphs = 0;
  let explicitBreaks = 0;
  for (const n of nodes) {
    if (n?.type === "pageBreak") explicitBreaks += 1;
    else if (n?.type !== "wordPageSetup") paragraphs += 1;
  }
  const estimatedByChars = Math.max(1, Math.ceil(clean.length / 800));
  return {
    chars: clean.length,
    paragraphs,
    pages: Math.max(explicitBreaks + 1, estimatedByChars),
  };
}

function clampZoom(value: number): number {
  return Math.max(ZOOM_STEPS[0], Math.min(ZOOM_STEPS[ZOOM_STEPS.length - 1], value));
}

function stepZoom(cur: number, dir: 1 | -1): number {
  const idx = ZOOM_STEPS.findIndex((z) => z >= cur - 1e-4);
  const base = idx < 0 ? ZOOM_STEPS.length - 1 : idx;
  const next = Math.max(0, Math.min(ZOOM_STEPS.length - 1, base + dir));
  return ZOOM_STEPS[next];
}

const WordDocumentEditor = forwardRef<NoteEditorHandle, NoteEditorProps>(function WordDocumentEditor(
  {
    note,
    onUpdate,
    onLocalUpdate,
    onHeadingsChange,
    onEditorReady,
    editable = true,
    isGuest = false,
  },
  ref,
) {
  const { t, i18n } = useTranslation();
  // Keep the existing editor instance and document when the interface language changes.
  const tRef = useRef(t);
  tRef.current = t;
  const initialDoc = useMemo(() => parseInitialWordContent(note.content), []);
  const [title, setTitle] = useState(note.title || "");
  const [pageSetup, setPageSetup] = useState<WordPageSetupAttrs>(() =>
    extractPageSetupFromDoc(initialDoc as { content?: Array<{ type?: string; attrs?: Record<string, unknown> }> }),
  );
  const shellRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrowEditor(shellRef, 768);
  const [showPageSetup, setShowPageSetup] = useState(false);
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [showHighlightPicker, setShowHighlightPicker] = useState(false);
  const [zoom, setZoom] = useState<number>(1);
  const [highContrast, setHighContrast] = useState<boolean>(() => {
    try {
      return localStorage.getItem(HIGH_CONTRAST_LS_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [busyAction, setBusyAction] = useState<"import" | "export" | "image" | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [stats, setStats] = useState({ chars: 0, paragraphs: 0, pages: 1 });
  const [, setSelectionTick] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [externalSearchLocate, setExternalSearchLocate] = useState<{ query: string; requestId: number }>({
    query: "",
    requestId: 0,
  });

  const noteIdRef = useRef(note.id);
  const titleRef = useRef(note.title || "");
  const lastEmittedTitleRef = useRef(note.title || "");
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasPendingSaveRef = useRef(false);
  const saveGenerationRef = useRef(0);
  const ackedGenerationRef = useRef(0);
  const lastLoadedVersionRef = useRef<number>(note.version ?? 0);
  const lastLoadedContentRef = useRef<string>(note.content || "");
  const isApplyingExternalRef = useRef(false);
  const isTitleComposingRef = useRef(false);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const pageSetupButtonRef = useRef<HTMLButtonElement | null>(null);
  const paperRef = useRef<HTMLDivElement | null>(null);

  const announce = useCallback((message: string) => {
    setAnnouncement("");
    window.setTimeout(() => setAnnouncement(message), 20);
  }, []);

  const extensions = useMemo(
    () => [
      ...getRichTextExtensions(),
      SoftKeyboardExtension,
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        underline: false,
        link: {
          openOnClick: false,
          autolink: true,
          linkOnPaste: true,
          protocols: ["http", "https", "mailto", "note"],
          HTMLAttributes: {
            target: "_blank",
            rel: "noopener noreferrer nofollow",
          },
        },
      }),
      EmptyEditorPlaceholder.configure({
        placeholder: () => tRef.current("wordEditorUi.placeholder"),
      }),
      WordImage.configure({ inline: true, allowBase64: true }),
      Underline,
      Highlight.configure({ multicolor: true }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: true }),
      TableRowWithHeight,
      TableHeader,
      TableCell,
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      IndentExtension,
      ...TextStyleKit,
      createSearchReplaceExtension(),
    ],
    [],
  );

  const emitHeadings = useCallback(
    (doc: ProseMirrorNode) => {
      if (!onHeadingsChange || !doc) return;
      const headings: NoteEditorHeading[] = [];
      let idx = 0;
      doc.descendants((node, pos) => {
        if (node.type?.name === "heading") {
          const text = String(node.textContent || "").trim();
          if (text) {
            headings.push({
              id: `word-h-${idx++}`,
              level: Number(node.attrs?.level || 1),
              text,
              pos,
            });
          }
        }
      });
      onHeadingsChange(headings);
    },
    [onHeadingsChange],
  );

  const editor = useEditor({
    extensions,
    content: initialDoc,
    editable,
    editorProps: {
      attributes: {
        class: "nowen-word-prosemirror",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": t("wordEditorUi.bodyEditor"),
        spellcheck: "true",
      },
    },
    onSelectionUpdate: () => {
      setSelectionTick((v) => v + 1);
    },
    onUpdate: ({ editor: ed }) => {
      if (isApplyingExternalRef.current) return;
      const json = ed.getJSON();
      const plain = ed.getText({ blockSeparator: "\n" });
      setPageSetup(extractPageSetupFromDoc(json as { content?: Array<{ type?: string; attrs?: Record<string, unknown> }> }));
      setStats(countStats(plain, json as { content?: Array<{ type?: string }> }));
      emitHeadings(ed.state.doc);

      const serialized = stabilizeNoteContentForPersistence(JSON.stringify(json));
      onLocalUpdate?.({
        content: serialized,
        contentText: plain,
        title: titleRef.current,
        _noteId: noteIdRef.current,
      });
      scheduleSave();
    },
  });

  const buildSnapshot = useCallback(() => {
    if (!editor || editor.isDestroyed) return null;
    const json = editor.getJSON();
    const content = stabilizeNoteContentForPersistence(JSON.stringify(json));
    const contentText = editor.getText({ blockSeparator: "\n" });
    return {
      content,
      contentText,
      title: titleRef.current,
    };
  }, [editor]);

  const flushSaveNow = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (!hasPendingSaveRef.current) return;
    hasPendingSaveRef.current = false;
    const snap = buildSnapshot();
    if (!snap) return;
    saveGenerationRef.current += 1;
    const gen = saveGenerationRef.current;
    onUpdate({
      content: snap.content,
      contentText: snap.contentText,
      title: snap.title,
      _noteId: noteIdRef.current,
      _saveGeneration: gen,
    });
  }, [buildSnapshot, onUpdate]);

  const scheduleSave = useCallback(() => {
    if (!editable) return;
    hasPendingSaveRef.current = true;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      flushSaveNow();
    }, SAVE_DEBOUNCE_MS);
  }, [editable, flushSaveNow]);

  // 初始化和权限切换不算正文编辑，避免仅打开旧文档就写回修复后的内容。
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(editable, false);
  }, [editor, editable]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setOptions({ editorProps: { ...editor.options.editorProps, attributes: { ...editor.options.editorProps.attributes, "aria-label": t("wordEditorUi.bodyEditor") } } });
  }, [editor, t]);

  // 注册滚动跳转（大纲点击）
  useEffect(() => {
    if (!editor || editor.isDestroyed || !onEditorReady) return;
    onEditorReady((pos: number) => {
      if (editor.isDestroyed) return;
      try {
        const clamped = Math.max(1, Math.min(pos, editor.state.doc.content.size));
        editor.chain().focus().setTextSelection(clamped).scrollIntoView().run();
      } catch {
        editor.commands.focus();
      }
    });
  }, [editor, onEditorReady]);

  // 初始化统计与大纲
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const json = editor.getJSON();
    const plain = editor.getText({ blockSeparator: "\n" });
    setStats(countStats(plain, json as { content?: Array<{ type?: string }> }));
    emitHeadings(editor.state.doc);
  }, [editor, emitHeadings]);

  // 切换笔记或接收远端更新
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const isNoteSwitch = noteIdRef.current !== note.id;
    if (isNoteSwitch) {
      flushSaveNow();
      noteIdRef.current = note.id;
      titleRef.current = note.title || "";
      setTitle(note.title || "");
      hasPendingSaveRef.current = false;
      saveGenerationRef.current = 0;
      ackedGenerationRef.current = 0;
      lastLoadedVersionRef.current = note.version ?? 0;
      lastLoadedContentRef.current = note.content || "";
      const nextDoc = parseInitialWordContent(note.content);
      isApplyingExternalRef.current = true;
      try {
        editor.commands.setContent(nextDoc, { emitUpdate: false });
        setPageSetup(extractPageSetupFromDoc(nextDoc as { content?: Array<{ type?: string; attrs?: Record<string, unknown> }> }));
        setStats(countStats(editor.getText({ blockSeparator: "\n" }), nextDoc as { content?: Array<{ type?: string }> }));
        emitHeadings(editor.state.doc);
      } finally {
        isApplyingExternalRef.current = false;
      }
      return;
    }

    if (
      !hasPendingSaveRef.current &&
      shouldSyncTitleValue({
        inputValue: titleRef.current,
        noteTitle: note.title || "",
        isComposing: isTitleComposingRef.current,
      })
    ) {
      titleRef.current = note.title || "";
      lastEmittedTitleRef.current = note.title || "";
      setTitle(note.title || "");
    }

    const incomingContent = note.content || "";
    const incomingVersion = note.version ?? 0;
    const hasUnconfirmedLocal =
      hasPendingSaveRef.current || saveGenerationRef.current > ackedGenerationRef.current;
    if (
      !hasUnconfirmedLocal &&
      incomingContent !== lastLoadedContentRef.current &&
      incomingVersion >= lastLoadedVersionRef.current
    ) {
      lastLoadedVersionRef.current = incomingVersion;
      lastLoadedContentRef.current = incomingContent;
      const nextDoc = parseInitialWordContent(incomingContent);
      isApplyingExternalRef.current = true;
      try {
        editor.commands.setContent(nextDoc, { emitUpdate: false });
        setPageSetup(extractPageSetupFromDoc(nextDoc as { content?: Array<{ type?: string; attrs?: Record<string, unknown> }> }));
        setStats(countStats(editor.getText({ blockSeparator: "\n" }), nextDoc as { content?: Array<{ type?: string }> }));
        emitHeadings(editor.state.doc);
      } finally {
        isApplyingExternalRef.current = false;
      }
    }
  }, [editor, emitHeadings, flushSaveNow, note.content, note.id, note.title, note.version]);

  useFlushOnUnmount(flushSaveNow);

  // 持久化无障碍高对比开关
  useEffect(() => {
    try {
      localStorage.setItem(HIGH_CONTRAST_LS_KEY, highContrast ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [highContrast]);

  useImperativeHandle(
    ref,
    () => ({
      flushSave: flushSaveNow,
      discardPending: () => {
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        hasPendingSaveRef.current = false;
      },
      getSnapshot: buildSnapshot,
      acknowledgeSave: (ack) => {
        if (ack.noteId !== noteIdRef.current) return;
        ackedGenerationRef.current = Math.max(ackedGenerationRef.current, ack.saveGeneration);
        lastLoadedVersionRef.current = Math.max(lastLoadedVersionRef.current, ack.version);
        if (!ack.preserveLocalEditor) {
          lastLoadedContentRef.current = ack.content;
        }
      },
      isReady: () => Boolean(editor && !editor.isDestroyed),
      getAgentSelection: () => editor && !editor.isDestroyed
        ? editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, "\n")
        : "",
      insertMarkdownAtCursor: (markdown: string) => {
        if (!editor || editor.isDestroyed || !editable) return false;
        const parsed: JSONContent = markdownToTiptapJSON(markdown);
        const nodes = Array.isArray(parsed?.content) ? parsed.content : [];
        if (nodes.length === 0) return false;
        return editor.chain().focus().insertContent(nodes).run();
      },
      replaceSelectionWithMarkdown: (markdown: string) => {
        if (!editor || editor.isDestroyed || !editable) return false;
        const parsed: JSONContent = markdownToTiptapJSON(markdown);
        const nodes = Array.isArray(parsed?.content) ? parsed.content : [];
        if (nodes.length === 0) return false;
        return editor.chain().focus().insertContent(nodes).run();
      },
      insertMarkdownAfterSelection: (markdown: string) => {
        if (!editor || editor.isDestroyed || !editable) return false;
        const parsed: JSONContent = markdownToTiptapJSON(markdown);
        const nodes = Array.isArray(parsed?.content) ? parsed.content : [];
        if (nodes.length === 0) return false;
        const { to } = editor.state.selection;
        const resolved = editor.state.doc.resolve(to);
        const insertPos = resolved.depth >= 1 ? resolved.after(1) : to;
        return editor.chain().focus().insertContentAt(insertPos, nodes).run();
      },
      prependMarkdown: (markdown: string) => {
        if (!editor || editor.isDestroyed || !editable) return false;
        const parsed: JSONContent = markdownToTiptapJSON(markdown);
        const nodes = Array.isArray(parsed?.content) ? parsed.content : [];
        if (nodes.length === 0) return false;
        // 避开首部的 wordPageSetup 节点
        const firstChild = editor.state.doc.firstChild;
        const insertPos = firstChild?.type.name === "wordPageSetup" ? firstChild.nodeSize : 0;
        return editor.chain().focus().insertContentAt(insertPos, nodes).run();
      },
      appendMarkdown: (markdown: string) => {
        if (!editor || editor.isDestroyed || !editable) return false;
        const parsed: JSONContent = markdownToTiptapJSON(markdown);
        const nodes = Array.isArray(parsed?.content) ? parsed.content : [];
        if (nodes.length === 0) return false;
        const endPos = editor.state.doc.content.size;
        return editor.chain().focus().insertContentAt(endPos, nodes).run();
      },
      undoLastEdit: () => {
        if (!editor || editor.isDestroyed || !editable) return false;
        return editor.chain().focus().undo().run();
      },
      scrollToText: (snippet: string) => {
        if (!editor || editor.isDestroyed || !snippet.trim()) return false;
        const needle = snippet.trim().slice(0, 120);
        let found: { from: number; to: number } | null = null;
        editor.state.doc.descendants((node, pos) => {
          if (found || !node.isText || !node.text) return false;
          const idx = node.text.indexOf(needle);
          if (idx >= 0) {
            found = { from: pos + idx, to: pos + idx + needle.length };
            return false;
          }
          return true;
        });
        if (!found) return false;
        editor.chain().focus().setTextSelection(found as { from: number; to: number }).scrollIntoView().run();
        return true;
      },
      getDocumentLines: () => editor && !editor.isDestroyed ? readTiptapLines(editor) : null,
      revealLineRange: (range) => Boolean(editor) && revealTiptapLines(editor!, range),
      applyLineEdits: (edits) => Boolean(editor) && applyTiptapLineEdits(editor!, edits),
    }),
    [buildSnapshot, editable, editor, flushSaveNow],
  );

  useEffect(() => (editor ? watchTiptapContent(editor, () => noteIdRef.current) : undefined), [editor]);

  // 更新文档顶部 wordPageSetup 节点（单次可撤销事务，自动落库）
  const updatePageSetup = useCallback(
    (patch: Partial<WordPageSetupAttrs>, feedback?: string) => {
      if (!editor || editor.isDestroyed || !editable) return;
      const next = normalizeWordPageSetup({ ...pageSetup, ...patch });
      setPageSetup(next);

      const { state, view } = editor;
      const tr = state.tr;
      let foundPos: number | null = null;
      state.doc.forEach((child, offset) => {
        if (foundPos === null && child.type.name === "wordPageSetup") {
          foundPos = offset;
        }
      });
      if (foundPos !== null) {
        tr.setNodeMarkup(foundPos, undefined, next);
      } else {
        const nodeType = state.schema.nodes.wordPageSetup;
        if (nodeType) {
          tr.insert(0, nodeType.create(next));
        }
      }
      view.dispatch(tr);
      if (feedback) announce(feedback);
    },
    [announce, editable, editor, pageSetup],
  );

  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value;
    setTitle(next);
    titleRef.current = next;
    const nativeEvent = e.nativeEvent as InputEvent | undefined;
    if (shouldSkipTitleChange({ eventIsComposing: nativeEvent?.isComposing, isComposing: isTitleComposingRef.current })) {
      return;
    }
    if (shouldEmitTitleUpdate({ title: next, noteTitle: note.title || "", lastEmittedTitle: lastEmittedTitleRef.current })) {
      lastEmittedTitleRef.current = next;
      scheduleSave();
    }
  };

  // The Office IR deliberately keeps its warnings stable for non-UI consumers.
  // Localize known diagnostics only at display time, retaining unknown details.
  const localizeOfficeDiagnostic = useCallback((message: string) => {
    const keys = ["imageWarning", "revisionsWarning", "commentsWarning", "textBoxesWarning", "chartsWarning", "saveCanceled"] as const;
    const matched = keys.find((key) => i18n.getResource("zh-CN", "translation", `wordEditorUi.${key}`) === message);
    return matched ? t(`wordEditorUi.${matched}`) : message;
  }, [i18n, t]);

  const handleImportDocx = useCallback(async () => {
    if (!editor || editor.isDestroyed || !editable || busyAction) return;
    const { pickDocxFile } = await import("@/lib/wordNoteService");
    const file = await pickDocxFile();
    if (!file) return;

    setBusyAction("import");
    announce(t("wordEditorUi.importing", { file: file.name }));
    let blobUrlsToRelease: string[] = [];
    try {
      const { parseDocx, irToTiptap } = await import("@/office");
      const ir = await parseDocx(file);
      blobUrlsToRelease = ir.resources?.blobUrls ?? [];

      const { doc, warnings } = await irToTiptap(ir, {
        resolveImageSrc: async (blobUrl, alt) => {
          if (!blobUrl.startsWith("blob:")) return blobUrl;
          const blob = ir.resources?.images?.get(blobUrl);
          if (!blob) return null;
          try {
            const ext = blob.type.includes("jpeg") ? "jpg" : blob.type.includes("gif") ? "gif" : "png";
            const imgFile = new File([blob], `${(alt || "word-image").replace(/[^\w.-]+/g, "_")}.${ext}`, {
              type: blob.type || "image/png",
            });
            const uploaded = await api.attachments.upload(noteIdRef.current, imgFile);
            return uploaded.url;
          } catch {
            return null;
          }
        },
      });

      const ok = await confirm({
        title: t("wordEditorUi.importFile", { file: file.name }),
        description:
          (warnings.length > 0
            ? `${t("wordEditorUi.importWarnings")}\n${warnings.map((w) => `· ${localizeOfficeDiagnostic(w)}`).join("\n")}\n\n`
            : "") + t("wordEditorUi.importConfirm"),
        confirmText: t("wordEditorUi.replaceImport"),
        danger: warnings.length > 0,
      });
      if (!ok) {
        announce(t("wordEditorUi.importCanceled"));
        return;
      }

      const repaired = repairTiptapJson(doc);
      editor.commands.setContent(repaired as JSONContent, { emitUpdate: true });
      const derivedTitle = file.name.replace(/\.docx$/i, "").trim();
      if (derivedTitle && (!titleRef.current.trim() || titleRef.current.includes("未命名") || titleRef.current.includes("无标题"))) {
        setTitle(derivedTitle);
        titleRef.current = derivedTitle;
      }
      flushSaveNow();
      toast.success(t("wordEditorUi.imported", { file: file.name }));
      announce(t("wordEditorUi.importSuccess", { file: file.name }));
    } catch (err) {
      const message = err instanceof Error ? localizeOfficeDiagnostic(err.message) : t("wordEditorUi.importError");
      toast.error(message);
      announce(t("wordEditorUi.importFailed", { message }));
    } finally {
      for (const u of blobUrlsToRelease) {
        try { URL.revokeObjectURL(u); } catch { /* ignore */ }
      }
      setBusyAction(null);
    }
  }, [announce, busyAction, editable, editor, flushSaveNow, localizeOfficeDiagnostic, t]);

  const handleExportDocx = useCallback(async () => {
    if (!editor || editor.isDestroyed || busyAction) return;
    setBusyAction("export");
    announce(t("wordEditorUi.exporting"));
    try {
      const [{ tiptapToIr, createDocx }, { downloadDocxBlob }] = await Promise.all([
        import("@/office"),
        import("@/lib/wordNoteService"),
      ]);
      const docTitle = titleRef.current.trim() || t("wordEditorUi.untitled");
      const ir = await tiptapToIr(editor.getJSON() as Parameters<typeof tiptapToIr>[0], { title: docTitle });
      const blob = await createDocx(ir, { title: docTitle });
      await downloadDocxBlob(blob, `${docTitle}.docx`);
      toast.success(t("wordEditorUi.exported"));
      announce(t("wordEditorUi.exportSuccess"));
    } catch (err) {
      const message = err instanceof Error ? localizeOfficeDiagnostic(err.message) : t("wordEditorUi.exportError");
      toast.error(message);
      announce(t("wordEditorUi.exportFailed", { message }));
    } finally {
      setBusyAction(null);
    }
  }, [announce, busyAction, editor, localizeOfficeDiagnostic, t]);

  const handlePrint = useCallback(() => {
    announce(t("wordEditorUi.printing"));
    window.print();
  }, [announce, t]);

  const handleInsertImageFile = useCallback(
    async (file: File | undefined) => {
      if (!file || !editor || editor.isDestroyed || !editable) return;
      setBusyAction("image");
      try {
        const uploaded = await api.attachments.upload(noteIdRef.current, file);
        editor.chain().focus().setImage({ src: uploaded.url, alt: file.name }).run();
        toast.success(t("wordEditorUi.imageInserted"));
        announce(t("wordEditorUi.imageInsertedFile", { file: file.name }));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("wordEditorUi.imageUploadFailed"));
      } finally {
        setBusyAction(null);
        if (imageInputRef.current) imageInputRef.current.value = "";
      }
    },
    [announce, editable, editor, t],
  );

  // 全局无障碍快捷键（Ctrl/Cmd+F 查找，Alt+P 页面设置，Alt+I 导入，Alt+E 导出，Esc 关闭面板并回正文）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const elsewhere = isShortcutForOthers(event, shellRef.current, '[data-word-editor="true"]');
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f") {
        const hasOpenDialog = Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
        if (!elsewhere && !hasOpenDialog) {
          event.preventDefault();
          setSearchOpen(true);
          return;
        }
      }
      if (event.key === "Escape" && (showPageSetup || showColorPicker || showHighlightPicker)) {
        event.preventDefault();
        setShowPageSetup(false);
        setShowColorPicker(false);
        setShowHighlightPicker(false);
        editor?.commands.focus();
        announce(t("wordEditorUi.returnBody"));
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !elsewhere) {
        const key = event.key.toLowerCase();
        if (key === "p") {
          event.preventDefault();
          setShowPageSetup((v) => !v);
        } else if (key === "i" && editable) {
          event.preventDefault();
          void handleImportDocx();
        } else if (key === "e") {
          event.preventDefault();
          void handleExportDocx();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [announce, editable, editor, handleExportDocx, handleImportDocx, showColorPicker, showHighlightPicker, showPageSetup, t]);

  useEffect(() => {
    const onOpen = () => setSearchOpen(true);
    const onClose = () => setSearchOpen(false);
    window.addEventListener("nowen:open-search", onOpen);
    window.addEventListener("nowen:close-search", onClose);
    return () => {
      window.removeEventListener("nowen:open-search", onOpen);
      window.removeEventListener("nowen:close-search", onClose);
    };
  }, []);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const pending = consumeSearchLocate(note.id);
    if (pending) {
      setExternalSearchLocate({ query: pending.query, requestId: pending.requestId });
      setSearchOpen(true);
    }
    return subscribeSearchLocate((request) => {
      if (request.targetId !== note.id) return;
      consumeSearchLocate(note.id);
      setExternalSearchLocate({ query: request.query, requestId: request.requestId });
      setSearchOpen(true);
    });
  }, [editor, note.id, note.content]);

  const effectiveZoom = highContrast ? Math.max(zoom, 1.2) : zoom;
  const paperDims = resolvePaperDimensionsPt(pageSetup.paperSize, pageSetup.orientation);
  const paperWidthPx = Math.round(paperDims.w * PT_TO_PX * effectiveZoom);
  const paperMinHeightPx = Math.round(paperDims.h * PT_TO_PX * effectiveZoom);

  const currentHeadingValue = editor?.isActive("heading", { level: 1 })
    ? "1"
    : editor?.isActive("heading", { level: 2 })
      ? "2"
      : editor?.isActive("heading", { level: 3 })
        ? "3"
        : editor?.isActive("heading", { level: 4 })
          ? "4"
          : "0";
  const currentTextStyle = editor?.getAttributes("textStyle") ?? {};
  const currentParagraphAttrs = editor?.getAttributes("paragraph") ?? {};
  const currentHeadingAttrs = editor?.getAttributes("heading") ?? {};
  const currentLineHeight = String(currentParagraphAttrs.lineHeight || currentHeadingAttrs.lineHeight || "");
  const isFirstLineIndented = currentParagraphAttrs.firstLineIndent === 2;
  const inTable = Boolean(editor?.isActive("table"));

  return (
    <div
      ref={shellRef}
      data-narrow={narrow}
      className="nowen-word-editor-shell relative"
      data-word-editor="true"
      data-high-contrast={highContrast ? "true" : "false"}
    >
      {/* 键盘与读屏快捷跳转 */}
      <a
        href="#nowen-word-body-anchor"
        className="nowen-word-skip-link"
        onClick={(e) => {
          e.preventDefault();
          editor?.commands.focus();
          announce(t("wordEditorUi.jumpedBody"));
        }}
      >
        {t("wordEditorUi.skipToBody")}
      </a>

      {/* 屏幕阅读器状态播报 */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      {editor && (
        <SearchReplacePanel
          editor={editor}
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          editable={editable}
          initialQuery={externalSearchLocate.query}
          locateRequestId={externalSearchLocate.requestId}
        />
      )}

      {/* Word 顶部双行紧凑工具栏 */}
      <div
        className="nowen-word-toolbar"
        role="toolbar"
        aria-label={t("wordEditorUi.toolbar")}
      >
        {/* 第一行：文档、页面、插入与右侧撤销/无障碍（左右均衡，消除留白） */}
        <div className="nowen-word-toolbar-row nowen-word-toolbar-row--primary">
          <div className="nowen-word-toolbar-group" role="group" aria-label={t("wordEditorUi.documentGroup")}>
            <span className="inline-flex items-center gap-1 rounded bg-blue-500/10 px-2 py-0.5 text-xs font-medium text-blue-600 dark:text-blue-400">
              <FileType2 size={13} aria-hidden="true" />
              Word
            </span>
            {!isGuest && editable && (
              <button
                type="button"
                className="nowen-word-btn"
                onClick={() => void handleImportDocx()}
                disabled={busyAction !== null}
                title={t("wordEditorUi.importTooltip")}
                aria-label={t("wordEditorUi.importLabel")}
              >
                {busyAction === "import" ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                <span>{t("wordEditorUi.import")}</span>
              </button>
            )}
            <button
              type="button"
              className="nowen-word-btn"
              onClick={() => void handleExportDocx()}
              disabled={busyAction !== null}
              title={t("wordEditorUi.exportTooltip")}
              aria-label={t("wordEditorUi.exportLabel")}
            >
              {busyAction === "export" ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
              <span>{t("wordEditorUi.export")}</span>
            </button>
            <button
              type="button"
              className="nowen-word-btn"
              onClick={handlePrint}
              title={t("wordEditorUi.printTooltip")}
              aria-label={t("wordEditorUi.printLabel")}
            >
              <Printer size={13} />
              <span>{t("wordEditorUi.print")}</span>
            </button>
            <button
              ref={pageSetupButtonRef}
              type="button"
              className="nowen-word-btn"
              aria-expanded={showPageSetup}
              aria-pressed={showPageSetup}
              onClick={() => setShowPageSetup((v) => !v)}
              title={t("wordEditorUi.pageTooltip")}
              aria-label={t("wordEditorUi.pageSetup")}
            >
              <Settings2 size={13} />
              <span>{t("wordEditorUi.page")}</span>
            </button>

            {editable && (
              <>
                <span className="nowen-word-toolbar-divider" aria-hidden="true" />
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  aria-hidden="true"
                  onChange={(e) => void handleInsertImageFile(e.target.files?.[0])}
                />
                {!isGuest && (
                  <button
                    type="button"
                    className="nowen-word-btn"
                    disabled={busyAction !== null}
                    onClick={() => imageInputRef.current?.click()}
                    title={t("wordEditorUi.imageTooltip")}
                    aria-label={t("wordEditorUi.insertImage")}
                  >
                    {busyAction === "image" ? <Loader2 size={13} className="animate-spin" /> : <ImageIcon size={13} />}
                    <span>{t("wordEditorUi.image")}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="nowen-word-btn"
                  onClick={() => {
                    editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
                    announce(t("wordEditorUi.tableInserted"));
                  }}
                  title={t("wordEditorUi.tableTooltip")}
                  aria-label={t("wordEditorUi.insertTable")}
                >
                  <Table2 size={13} />
                  <span>{t("wordEditorUi.table")}</span>
                </button>
                <button
                  type="button"
                  className="nowen-word-btn"
                  onClick={() => {
                    editor?.chain().focus().insertPageBreak().run();
                    announce(t("wordEditorUi.pageBreakInserted"));
                  }}
                  title={t("wordEditorUi.pageBreakTooltip")}
                  aria-label={t("wordEditorUi.insertPageBreak")}
                >
                  <Scissors size={13} />
                  <span>{t("wordEditorUi.pageBreak")}</span>
                </button>
              </>
            )}
          </div>

          <div className="nowen-word-toolbar-group" role="group" aria-label={t("wordEditorUi.historyGroup")}>
            {editable && (
              <>
                <button
                  type="button"
                  className="nowen-word-btn"
                  onClick={() => editor?.chain().focus().undo().run()}
                  disabled={!editor?.can().undo()}
                  title={t("wordEditorUi.undoTooltip")}
                  aria-label={t("wordEditorUi.undo")}
                >
                  <Undo2 size={14} />
                </button>
                <button
                  type="button"
                  className="nowen-word-btn"
                  onClick={() => editor?.chain().focus().redo().run()}
                  disabled={!editor?.can().redo()}
                  title={t("wordEditorUi.redoTooltip")}
                  aria-label={t("wordEditorUi.redo")}
                >
                  <Redo2 size={14} />
                </button>
                <span className="nowen-word-toolbar-divider" aria-hidden="true" />
              </>
            )}
            <button
              type="button"
              className="nowen-word-btn"
              aria-pressed={highContrast}
              onClick={() => {
                setHighContrast((prev) => {
                  const next = !prev;
                  announce(next ? t("wordEditorUi.contrastEnabled") : t("wordEditorUi.contrastDisabled"));
                  return next;
                });
              }}
              title={t("wordEditorUi.contrastTooltip")}
              aria-label={t("wordEditorUi.contrastLabel")}
            >
              <Contrast size={13} />
              <span>{t("wordEditorUi.accessibility")}</span>
            </button>
          </div>
        </div>

        {/* 第二行：文字样式与段落排版（紧凑流式排列） */}
        {editable && (
          <div className="nowen-word-toolbar-row" role="group" aria-label={t("wordEditorUi.formatGroup")}>
            <select
              className="nowen-word-select nowen-word-select--heading"
              aria-label={t("wordEditorUi.paragraphStyle")}
              title={t("wordEditorUi.paragraphStyleTooltip")}
              value={currentHeadingValue}
              onChange={(e) => {
                const lvl = Number(e.target.value);
                if (!editor) return;
                if (lvl === 0) editor.chain().focus().setParagraph().run();
                else editor.chain().focus().toggleHeading({ level: lvl as 1 | 2 | 3 | 4 }).run();
              }}
            >
              <option value="0">{t("wordEditorUi.paragraph")}</option>
              <option value="1">{t("wordEditorUi.heading1")}</option>
              <option value="2">{t("wordEditorUi.heading2")}</option>
              <option value="3">{t("wordEditorUi.heading3")}</option>
              <option value="4">{t("wordEditorUi.heading4")}</option>
            </select>

            <select
              className="nowen-word-select nowen-word-select--font"
              aria-label={t("wordEditorUi.font")}
              title={t("wordEditorUi.fontTooltip")}
              value={String(currentTextStyle.fontFamily || "")}
              onChange={(e) => {
                if (!editor) return;
                const val = e.target.value;
                if (!val) editor.chain().focus().unsetFontFamily?.().run();
                else editor.chain().focus().setFontFamily?.(val).run();
              }}
            >
              {FONT_FAMILIES.map((f) => (
                <option key={f.label} value={f.value}>{f.label.startsWith("wordEditorUi.") ? t(f.label) : f.label}</option>
              ))}
            </select>

            <select
              className="nowen-word-select nowen-word-select--size"
              aria-label={t("wordEditorUi.fontSize")}
              title={t("wordEditorUi.fontSizeTooltip")}
              value={String(currentTextStyle.fontSize || "")}
              onChange={(e) => {
                if (!editor) return;
                const val = e.target.value;
                if (!val) editor.chain().focus().unsetFontSize().run();
                else editor.chain().focus().setFontSize(val).run();
              }}
            >
              {WORD_FONT_SIZES.map((s) => (
                <option key={s.label} value={s.value}>{s.label.startsWith("wordEditorUi.") ? t(s.label) : s.label}</option>
              ))}
            </select>

            <button
              type="button"
              className="nowen-word-btn"
              aria-pressed={Boolean(editor?.isActive("bold"))}
              onClick={() => editor?.chain().focus().toggleBold().run()}
              title={t("wordEditorUi.boldTooltip")}
              aria-label={t("wordEditorUi.bold")}
            >
              <Bold size={14} />
            </button>
            <button
              type="button"
              className="nowen-word-btn"
              aria-pressed={Boolean(editor?.isActive("italic"))}
              onClick={() => editor?.chain().focus().toggleItalic().run()}
              title={t("wordEditorUi.italicTooltip")}
              aria-label={t("wordEditorUi.italic")}
            >
              <Italic size={14} />
            </button>
            <button
              type="button"
              className="nowen-word-btn"
              aria-pressed={Boolean(editor?.isActive("underline"))}
              onClick={() => editor?.chain().focus().toggleUnderline().run()}
              title={t("wordEditorUi.underlineTooltip")}
              aria-label={t("wordEditorUi.underline")}
            >
              <UnderlineIcon size={14} />
            </button>
            <button
              type="button"
              className="nowen-word-btn"
              aria-pressed={Boolean(editor?.isActive("strike"))}
              onClick={() => editor?.chain().focus().toggleStrike().run()}
              title={t("wordEditorUi.strike")}
              aria-label={t("wordEditorUi.strike")}
            >
              <Strikethrough size={14} />
            </button>

            {/* 文字颜色 */}
            <div className="relative">
              <button
                type="button"
                className="nowen-word-btn"
                aria-expanded={showColorPicker}
                aria-label={t("wordEditorUi.textColor")}
                title={t("wordEditorUi.textColorTooltip")}
                onClick={() => {
                  setShowColorPicker((v) => !v);
                  setShowHighlightPicker(false);
                }}
              >
                <Palette size={14} />
              </button>
              {showColorPicker && (
                <div
                  role="dialog"
                  aria-label={t("wordEditorUi.textColorPicker")}
                  className="absolute left-0 top-8 z-30 w-48 rounded-lg border border-app-border bg-app-elevated p-2 shadow-lg"
                >
                  <MobileBackClose onBack={() => setShowColorPicker(false)} />
                  <div className="grid grid-cols-6 gap-1.5">
                    {COLOR_PRESETS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        aria-label={t("wordEditorUi.textColorValue", { color })}
                        className="h-6 w-6 rounded border border-app-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-primary"
                        style={{ backgroundColor: color }}
                        onClick={() => {
                          editor?.chain().focus().setColor(color).run();
                          setShowColorPicker(false);
                        }}
                      />
                    ))}
                  </div>
                  <button
                    type="button"
                    className="mt-2 w-full rounded border border-app-border py-1 text-xs text-tx-secondary hover:bg-app-hover"
                    onClick={() => {
                      editor?.chain().focus().unsetColor().run();
                      setShowColorPicker(false);
                    }}
                  >
                    {t("wordEditorUi.resetColor")}
                  </button>
                </div>
              )}
            </div>

            {/* 高亮底色 */}
            <div className="relative">
              <button
                type="button"
                className="nowen-word-btn"
                aria-expanded={showHighlightPicker}
                aria-label={t("wordEditorUi.highlight")}
                title={t("wordEditorUi.highlightTooltip")}
                onClick={() => {
                  setShowHighlightPicker((v) => !v);
                  setShowColorPicker(false);
                }}
              >
                <Highlighter size={14} />
              </button>
              {showHighlightPicker && (
                <div
                  role="dialog"
                  aria-label={t("wordEditorUi.highlightPicker")}
                  className="absolute left-0 top-8 z-30 w-48 rounded-lg border border-app-border bg-app-elevated p-2 shadow-lg"
                >
                  <MobileBackClose onBack={() => setShowHighlightPicker(false)} />
                  <div className="grid grid-cols-6 gap-1.5">
                    {HIGHLIGHT_PRESETS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        aria-label={t("wordEditorUi.highlightValue", { color })}
                        className="h-6 w-6 rounded border border-app-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-primary"
                        style={{ backgroundColor: color }}
                        onClick={() => {
                          editor?.chain().focus().setHighlight({ color }).run();
                          setShowHighlightPicker(false);
                        }}
                      />
                    ))}
                  </div>
                  <button
                    type="button"
                    className="mt-2 w-full rounded border border-app-border py-1 text-xs text-tx-secondary hover:bg-app-hover"
                    onClick={() => {
                      editor?.chain().focus().unsetHighlight().run();
                      setShowHighlightPicker(false);
                    }}
                  >
                    {t("wordEditorUi.clearHighlight")}
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              className="nowen-word-btn"
              onClick={() => editor?.chain().focus().unsetAllMarks().run()}
              title={t("wordEditorUi.clearFormat")}
              aria-label={t("wordEditorUi.clearFormat")}
            >
              <RemoveFormatting size={14} />
            </button>

            <span className="nowen-word-toolbar-divider" aria-hidden="true" />

            <button
              type="button"
              className="nowen-word-btn"
              aria-pressed={Boolean(editor?.isActive({ textAlign: "left" }))}
              onClick={() => editor?.chain().focus().setTextAlign("left").run()}
              title={t("wordEditorUi.alignLeft")}
              aria-label={t("wordEditorUi.alignLeft")}
            >
              <AlignLeft size={14} />
            </button>
            <button
              type="button"
              className="nowen-word-btn"
              aria-pressed={Boolean(editor?.isActive({ textAlign: "center" }))}
              onClick={() => editor?.chain().focus().setTextAlign("center").run()}
              title={t("wordEditorUi.alignCenter")}
              aria-label={t("wordEditorUi.alignCenter")}
            >
              <AlignCenter size={14} />
            </button>
            <button
              type="button"
              className="nowen-word-btn"
              aria-pressed={Boolean(editor?.isActive({ textAlign: "right" }))}
              onClick={() => editor?.chain().focus().setTextAlign("right").run()}
              title={t("wordEditorUi.alignRight")}
              aria-label={t("wordEditorUi.alignRight")}
            >
              <AlignRight size={14} />
            </button>
            <button
              type="button"
              className="nowen-word-btn"
              aria-pressed={Boolean(editor?.isActive({ textAlign: "justify" }))}
              onClick={() => editor?.chain().focus().setTextAlign("justify").run()}
              title={t("wordEditorUi.alignJustify")}
              aria-label={t("wordEditorUi.alignJustify")}
            >
              <AlignJustify size={14} />
            </button>
            <button
              type="button"
              className="nowen-word-btn"
              aria-pressed={isFirstLineIndented}
              onClick={() => editor?.chain().focus().toggleFirstLineIndent().run()}
              title={t("wordEditorUi.indentTooltip")}
              aria-label={t("wordEditorUi.indent")}
            >
              <IndentIncrease size={14} />
            </button>

            <select
              className="nowen-word-select nowen-word-select--line"
              aria-label={t("wordEditorUi.paragraphLine")}
              title={t("wordEditorUi.paragraphLineTooltip")}
              value={currentLineHeight}
              onChange={(e) => {
                const val = e.target.value || null;
                editor?.chain().focus().setParagraphLineHeight(val).run();
              }}
            >
              {LINE_HEIGHT_OPTIONS.map((opt) => (
                <option key={opt.label} value={opt.value}>{opt.label.startsWith("wordEditorUi.") ? t(opt.label) : opt.label}</option>
              ))}
            </select>

            <button
              type="button"
              className="nowen-word-btn"
              aria-pressed={Boolean(editor?.isActive("bulletList"))}
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
              title={t("wordEditorUi.bulletList")}
              aria-label={t("wordEditorUi.bulletList")}
            >
              <List size={14} />
            </button>
            <button
              type="button"
              className="nowen-word-btn"
              aria-pressed={Boolean(editor?.isActive("orderedList"))}
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
              title={t("wordEditorUi.orderedList")}
              aria-label={t("wordEditorUi.orderedList")}
            >
              <ListOrdered size={14} />
            </button>
            <button
              type="button"
              className="nowen-word-btn"
              aria-pressed={Boolean(editor?.isActive("taskList"))}
              onClick={() => editor?.chain().focus().toggleTaskList().run()}
              title={t("wordEditorUi.taskList")}
              aria-label={t("wordEditorUi.taskList")}
            >
              <CheckSquare size={14} />
            </button>
          </div>
        )}
      </div>

      {/* 表格上下文快捷操作条（光标位于表格内时出现） */}
      {editable && inTable && (
        <div
          className="flex flex-wrap items-center gap-1.5 border-b border-app-border bg-app-elevated px-3 py-1.5 text-xs"
          role="toolbar"
          aria-label={t("wordEditorUi.tableControls")}
        >
          <span className="font-medium text-tx-secondary mr-1">{t("wordEditorUi.tableEditing")}</span>
          <button type="button" className="nowen-word-btn" onClick={() => editor?.chain().focus().addRowAfter().run()}>
            {t("wordEditorUi.addRowBelow")}
          </button>
          <button type="button" className="nowen-word-btn" onClick={() => editor?.chain().focus().addColumnAfter().run()}>
            {t("wordEditorUi.addColumnRight")}
          </button>
          <button type="button" className="nowen-word-btn" onClick={() => editor?.chain().focus().deleteRow().run()}>
            {t("wordEditorUi.deleteRow")}
          </button>
          <button type="button" className="nowen-word-btn" onClick={() => editor?.chain().focus().deleteColumn().run()}>
            {t("wordEditorUi.deleteColumn")}
          </button>
          <button type="button" className="nowen-word-btn" onClick={() => editor?.chain().focus().mergeCells().run()}>
            {t("wordEditorUi.mergeCells")}
          </button>
          <button type="button" className="nowen-word-btn" onClick={() => editor?.chain().focus().splitCell().run()}>
            {t("wordEditorUi.splitCell")}
          </button>
          <button
            type="button"
            className="nowen-word-btn text-red-600 dark:text-red-400"
            onClick={() => editor?.chain().focus().deleteTable().run()}
          >
            {t("wordEditorUi.deleteTable")}
          </button>
        </div>
      )}

      {/* 可折叠页面设置面板 */}
      {showPageSetup && (
        <section
          aria-label={t("wordEditorUi.pageSetupPanel")}
          className="border-b border-app-border bg-app-elevated px-4 py-3 text-xs"
        >
          <div className="mx-auto grid max-w-4xl grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex flex-col gap-1">
              <span className="font-medium text-tx-secondary">{t("wordEditorUi.paperSize")}</span>
              <select
                className="nowen-word-select"
                disabled={!editable}
                value={pageSetup.paperSize}
                onChange={(e) =>
                  updatePageSetup(
                    { paperSize: e.target.value as WordPaperSize },
                    t("wordEditorUi.paperSizeChanged", { size: e.target.value }),
                  )
                }
              >
                <option value="A4">A4（210 × 297 mm）</option>
                <option value="A5">A5（148 × 210 mm）</option>
                <option value="Letter">{t("wordEditorUi.paperLetter")}</option>
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-medium text-tx-secondary">{t("wordEditorUi.orientation")}</span>
              <select
                className="nowen-word-select"
                disabled={!editable}
                value={pageSetup.orientation}
                onChange={(e) => {
                  const orientation = e.target.value as WordOrientation;
                  updatePageSetup(
                    { orientation },
                    t("wordEditorUi.orientationChanged", { orientation: t(orientation === "landscape" ? "wordEditorUi.landscape" : "wordEditorUi.portrait") }),
                  );
                }}
              >
                <option value="portrait">{t("wordEditorUi.portraitLong")}</option>
                <option value="landscape">{t("wordEditorUi.landscapeLong")}</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className="font-medium text-tx-secondary">{t("wordEditorUi.marginPresets")}</span>
              <div className="flex flex-wrap gap-1.5">
                {MARGIN_PRESETS.map((preset) => {
                  const active =
                    pageSetup.marginTop === preset.top &&
                    pageSetup.marginLeft === preset.left &&
                    pageSetup.marginRight === preset.right;
                  return (
                    <button
                      key={t(preset.label)}
                      type="button"
                      disabled={!editable}
                      aria-pressed={active}
                      className="nowen-word-btn border border-app-border"
                      onClick={() =>
                        updatePageSetup(
                          {
                            marginTop: preset.top,
                            marginRight: preset.right,
                            marginBottom: preset.bottom,
                            marginLeft: preset.left,
                          },
                          t("wordEditorUi.marginChanged", { margin: t(preset.label) }),
                        )
                      }
                    >
                      {t(preset.label)}
                    </button>
                  );
                })}
              </div>
            </label>

            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className="font-medium text-tx-secondary">{t("wordEditorUi.headerLabel")}</span>
              <input
                type="text"
                disabled={!editable}
                className="nowen-word-input h-8 rounded-md border border-app-border bg-app-bg px-2.5 text-xs text-tx-primary"
                placeholder={t("wordEditorUi.headerPlaceholder")}
                value={pageSetup.headerText}
                onChange={(e) => updatePageSetup({ headerText: e.target.value })}
              />
            </label>

            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className="font-medium text-tx-secondary">{t("wordEditorUi.footerLabel")}</span>
              <input
                type="text"
                disabled={!editable}
                className="nowen-word-input h-8 rounded-md border border-app-border bg-app-bg px-2.5 text-xs text-tx-primary"
                placeholder={t("wordEditorUi.footerPlaceholder")}
                value={pageSetup.footerText}
                onChange={(e) => updatePageSetup({ footerText: e.target.value })}
              />
            </label>
          </div>
          <div className="mx-auto mt-2 flex max-w-4xl justify-end">
            <button
              type="button"
              className="nowen-word-btn border border-app-border"
              onClick={() => {
                setShowPageSetup(false);
                pageSetupButtonRef.current?.focus();
              }}
            >
              {t("wordEditorUi.pageSetupDone")}
            </button>
          </div>
        </section>
      )}

      {/* Word 纸张编辑画布 */}
      <div className="nowen-word-canvas" id="nowen-word-body-anchor">
        <div
          ref={paperRef}
          className="nowen-word-paper nowen-word-print-target"
          style={{
            width: `${paperWidthPx}px`,
            minHeight: `${paperMinHeightPx}px`,
            paddingTop: `${Math.round(pageSetup.marginTop * PT_TO_PX * effectiveZoom)}px`,
            paddingRight: `${Math.round(pageSetup.marginRight * PT_TO_PX * effectiveZoom)}px`,
            paddingBottom: `${Math.round(pageSetup.marginBottom * PT_TO_PX * effectiveZoom)}px`,
            paddingLeft: `${Math.round(pageSetup.marginLeft * PT_TO_PX * effectiveZoom)}px`,
            fontSize: `${Math.round(15 * effectiveZoom)}px`,
          }}
        >
          {pageSetup.headerText && (
            <div className="nowen-word-header-bar" aria-label={t("wordEditorUi.header", { text: pageSetup.headerText })}>
              {pageSetup.headerText}
            </div>
          )}

          {/* 文档标题 */}
          <input
            type="text"
            value={title}
            readOnly={!editable}
            aria-label={t("wordEditorUi.title")}
            placeholder={t("wordEditorUi.titlePlaceholder")}
            className={cn(
              "nowen-word-input mb-4 w-full border-0 border-b border-gray-200 bg-transparent pb-2 text-2xl font-bold text-gray-900 placeholder:text-gray-400 focus:border-blue-500 focus:outline-none",
            )}
            onCompositionStart={() => {
              isTitleComposingRef.current = true;
            }}
            onCompositionEnd={(e) => {
              isTitleComposingRef.current = false;
              const next = (e.target as HTMLInputElement).value;
              setTitle(next);
              titleRef.current = next;
              scheduleSave();
            }}
            onChange={handleTitleChange}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isTitleComposingRef.current) {
                e.preventDefault();
                editor?.commands.focus("start");
              }
            }}
          />

          <EditorContent editor={editor} className="flex flex-1 flex-col" />

          {pageSetup.footerText && (
            <div className="nowen-word-footer-bar" aria-label={t("wordEditorUi.footer", { text: pageSetup.footerText })}>
              {pageSetup.footerText}
            </div>
          )}
        </div>
      </div>

      {/* 底部状态栏（字数、纸张与缩放） */}
      <footer className="nowen-word-statusbar" aria-label={t("wordEditorUi.statusbar")}>
        <div className="flex flex-wrap items-center gap-3">
          <span>{pageSetup.paperSize} {pageSetup.orientation === "landscape" ? t("wordEditorUi.landscape") : t("wordEditorUi.portrait")}</span>
          <span aria-label={t("wordEditorUi.charCountAccessible", { count: stats.chars })}>{t("wordEditorUi.charCount", { count: stats.chars })}</span>
          <span>{t("wordEditorUi.paragraphCount", { count: stats.paragraphs })}</span>
          <span>{t("wordEditorUi.estimatedPages", { count: stats.pages })}</span>
          {!editable && <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-600">{t("wordEditorUi.readOnly")}</span>}
        </div>
        <div className="flex items-center gap-1" role="group" aria-label={t("wordEditorUi.zoomControls")}>
          <button
            type="button"
            className="nowen-word-btn"
            disabled={zoom <= ZOOM_STEPS[0]}
            onClick={() => {
              const next = clampZoom(stepZoom(zoom, -1));
              setZoom(next);
              announce(t("wordEditorUi.zoomChanged", { percent: Math.round(next * 100) }));
            }}
            aria-label={t("wordEditorUi.zoomOut")}
            title={t("wordEditorUi.zoomOut")}
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            className="nowen-word-btn min-w-[52px] tabular-nums"
            onClick={() => {
              setZoom(1);
              announce(t("wordEditorUi.zoomReset"));
            }}
            aria-label={t("wordEditorUi.zoomCurrent", { percent: Math.round(effectiveZoom * 100) })}
            title={t("wordEditorUi.zoomResetTooltip")}
          >
            {Math.round(effectiveZoom * 100)}%
          </button>
          <button
            type="button"
            className="nowen-word-btn"
            disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
            onClick={() => {
              const next = clampZoom(stepZoom(zoom, 1));
              setZoom(next);
              announce(t("wordEditorUi.zoomChanged", { percent: Math.round(next * 100) }));
            }}
            aria-label={t("wordEditorUi.zoomIn")}
            title={t("wordEditorUi.zoomIn")}
          >
            <ZoomIn size={14} />
          </button>
        </div>
      </footer>
    </div>
  );
});

export default WordDocumentEditor;
