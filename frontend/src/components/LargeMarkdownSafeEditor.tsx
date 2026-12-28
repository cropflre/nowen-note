import { useEditorFind } from "@/hooks/useEditorFind";
import { isolateHistory } from "@codemirror/commands";
import { agentMarkdownChanges } from "@/lib/agentEdits";
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Compartment, EditorState } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  keymap,
  lineNumbers,
  placeholder,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  undo,
} from "@codemirror/commands";
import {
  highlightSelectionMatches,
  openSearchPanel,
  searchKeymap,
} from "@codemirror/search";
import {
  bracketMatching,
  defaultHighlightStyle,
  syntaxHighlighting,
  unfoldAll,
} from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { oneDark } from "@codemirror/theme-one-dark";
import { AlertTriangle, Code2, Eye, FileText, Gauge, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";

import TagInput from "@/components/TagInput";
import { MarkdownPreview } from "@/components/MarkdownPreview";
import type {
  NoteEditorHandle,
  NoteEditorProps,
} from "@/components/editors/types";
import { useFlushOnUnmount } from "@/components/editors/useFlushOnUnmount";
import { normalizeToMarkdown } from "@/lib/contentFormat";
import { EditorOwnContent } from "@/lib/editorOwnContent";
import { stabilizeNoteContentForPersistence } from "@/lib/noteContentPersistence";
import { internalMarkdownMarkerExtensions } from "@/lib/markdownInternalMarkers";
import { markdownFolding } from "@/lib/markdownFolding";
import { scrollMarkdownPreviewToPosition } from "@/lib/markdownPreviewOutline";
import {
  buildLargeMarkdownSearchText,
  formatLargeMarkdownSize,
} from "@/lib/largeMarkdownSafety";
import {
  applyMarkdownTaskCheckboxChange,
  getMarkdownTaskCheckboxChange,
} from "@/lib/markdownTasks";
import {
  createMarkdownAnalysisController,
  type MarkdownAnalysisController,
} from "@/lib/markdownAnalysisClient";
import type {
  MarkdownAnalysisResult,
  MarkdownAnalysisStats,
} from "@/lib/markdownAnalysis";
import {
  resolveEditorRuntimeDecision,
  type EditorRuntimeMode,
} from "@/lib/editorRuntimePolicy";
import { cn } from "@/lib/utils";
import { applyCodeMirrorLineEdits, revealCodeMirrorLines } from "@/lib/codeMirrorLineEdits";
import { hasEditorSplitMirrorSubscribers } from "@/lib/editorSplitMirror";
import { SharedMarkdownEditor } from "@/lib/sharedMarkdownEditor";
import { notifyEditorContentChanged } from "@/lib/editorContentEvents";
import { parseMarkdownLines } from "@/lib/novelEngine";

interface LargeMarkdownSafeEditorProps extends NoteEditorProps {
  onAIAssistant?: () => void;
}

const EMPTY_STATS: MarkdownAnalysisStats = {
  chars: 0,
  charsNoSpace: 0,
  words: 0,
};

const baseTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "transparent",
    fontSize: "14px",
  },
  ".cm-scroller": {
    overflow: "auto",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    lineHeight: "1.65",
  },
  ".cm-content": {
    minHeight: "100%",
    padding: "14px 0 40px",
    caretColor: "var(--color-accent-primary, #3b82f6)",
  },
  ".cm-line": {
    padding: "0 14px",
  },
  ".cm-gutters": {
    border: "none",
    background: "transparent",
    color: "var(--color-tx-tertiary, #94a3b8)",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-activeLine, .cm-activeLineGutter": {
    backgroundColor: "rgba(128, 128, 128, 0.05)",
  },
});

function isDarkMode(): boolean {
  return typeof document !== "undefined"
    && document.documentElement.classList.contains("dark");
}

function performanceExtensions(mode: EditorRuntimeMode, language?: string) {
  if (mode === "lightweight-edit") return [];
  return [
    markdown({ base: markdownLanguage }),
    markdownFolding(language),
    syntaxHighlighting(defaultHighlightStyle),
    EditorView.lineWrapping,
  ];
}

/**
 * CodeMirror viewport editor for medium and large Markdown documents.
 *
 * CodeMirror owns the document and only paints the visible viewport. React never stores the full
 * Markdown string. Whole-document outline/statistics/search-text work is debounced and delegated
 * to a Worker. Emergency save/snapshot paths retain a bounded synchronous fallback so Worker
 * failures cannot lose user data.
 */
const LargeMarkdownSafeEditor = forwardRef<
  NoteEditorHandle,
  LargeMarkdownSafeEditorProps
>(function LargeMarkdownSafeEditor(
  {
    note,
    onUpdate,
    onLocalUpdate,
    onTagsChange,
    onHeadingsChange,
    onEditorReady,
    editable = true,
    isGuest = false,
    searchQuery,
    yDoc,
    awareness,
  },
  forwardedRef,
) {
  const { t, i18n } = useTranslation();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const previewRootRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLInputElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const analysisTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const analysisControllerRef = useRef<MarkdownAnalysisController | null>(null);
  const analysisRequestRef = useRef<{ requestId: number; version: number } | null>(null);
  const latestAnalysisRef = useRef<MarkdownAnalysisResult | null>(null);
  const latestAnalysisVersionRef = useRef(-1);
  const contentVersionRef = useRef(0);
  const dirtyRef = useRef(false);
  const ownContentRef = useRef(new EditorOwnContent());
  const [sharedText] = useState(() => new SharedMarkdownEditor());
  const isSettingContentRef = useRef(false);
  const lastNoteIdRef = useRef(note.id);
  const onUpdateRef = useRef(onUpdate);
  const onLocalUpdateRef = useRef(onLocalUpdate);
  const onHeadingsChangeRef = useRef(onHeadingsChange);
  const emitSaveRef = useRef<() => void>(() => {});
  const themeCompartmentRef = useRef(new Compartment());
  const editableCompartmentRef = useRef(new Compartment());
  const performanceCompartmentRef = useRef(new Compartment());
  const previewActiveRef = useRef(false);

  const [sourceCharacters, setSourceCharacters] = useState(0);
  const [stats, setStats] = useState<MarkdownAnalysisStats>(EMPTY_STATS);
  const [analysisPending, setAnalysisPending] = useState(true);
  const analysisPendingRef = useRef(true);
  analysisPendingRef.current = analysisPending;
  const charCountTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [previewMarkdown, setPreviewMarkdown] = useState<string | null>(null);

  previewActiveRef.current = previewMarkdown !== null;

  onUpdateRef.current = onUpdate;
  onLocalUpdateRef.current = onLocalUpdate;
  onHeadingsChangeRef.current = onHeadingsChange;

  const initialMarkdown = useMemo(
    () => normalizeToMarkdown(note.content, note.contentText, note.contentFormat),
    [note.content, note.contentText, note.contentFormat],
  );

  const runtimeDecision = useMemo(() => resolveEditorRuntimeDecision({
    content: initialMarkdown,
    contentFormat: "markdown",
  }), [initialMarkdown]);

  const scheduleAnalysis = useCallback((delay = 450) => {
    if (analysisTimerRef.current) globalThis.clearTimeout(analysisTimerRef.current);
    if (!analysisPendingRef.current) {
      analysisPendingRef.current = true;
      setAnalysisPending(true);
    }
    analysisTimerRef.current = globalThis.setTimeout(() => {
      analysisTimerRef.current = null;
      const view = viewRef.current;
      const controller = analysisControllerRef.current;
      if (!view || !controller) return;
      const version = contentVersionRef.current;
      const requestId = controller.analyze(view.state.doc.toString());
      analysisRequestRef.current = { requestId, version };
    }, delay);
  }, []);

  useEffect(() => {
    const controller = createMarkdownAnalysisController({
      onResult: ({ requestId, result }) => {
        const request = analysisRequestRef.current;
        if (!request || request.requestId !== requestId) return;
        if (request.version !== contentVersionRef.current) return;
        latestAnalysisRef.current = result;
        latestAnalysisVersionRef.current = request.version;
        setStats(result.stats);
        setAnalysisPending(false);
        onHeadingsChangeRef.current?.(result.headings);
      },
      onError: (error) => {
        console.warn("[LargeMarkdownSafeEditor] background analysis failed; fallback scheduled", error);
      },
    });
    analysisControllerRef.current = controller;
    return () => {
      controller.destroy();
      if (analysisControllerRef.current === controller) analysisControllerRef.current = null;
    };
  }, []);

  const currentSearchText = useCallback((markdownText: string): string => {
    if (
      latestAnalysisVersionRef.current === contentVersionRef.current
      && latestAnalysisRef.current
    ) {
      return latestAnalysisRef.current.plainText;
    }
    return buildLargeMarkdownSearchText(markdownText);
  }, []);

  const emitSave = useCallback(() => {
    if (!dirtyRef.current) return;
    const view = viewRef.current;
    if (!view) return;

    const markdownText = view.state.doc.toString();
    const title = titleRef.current?.value || note.title;

    // 接上共享文档后正文已经从那里送出；加密内容不进共享文档，仍然整篇保存。
    if (!sharedText.isShared() || /nowen-encrypted/i.test(markdownText)) {
      // 父组件写回的是规范化后的正文，两种形式都要认得出来。
      let echoed = markdownText;
      try { echoed = stabilizeNoteContentForPersistence(markdownText, "markdown"); } catch { /* 父组件会拒绝保存，不会有回声 */ }
      sharedText.sent(markdownText);
      onUpdateRef.current({
        title,
        content: markdownText,
        contentText: currentSearchText(markdownText),
        _noteId: note.id,
        _saveGeneration: ownContentRef.current.emit(note.id, view, markdownText, echoed),
      });
    } else if (title !== note.title) {
      onUpdateRef.current({ title, _noteId: note.id });
    }

    dirtyRef.current = false;
  }, [currentSearchText, note.id, note.title, sharedText]);
  emitSaveRef.current = emitSave;

  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current) globalThis.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = globalThis.setTimeout(() => {
      saveTimerRef.current = null;
      emitSaveRef.current();
    }, 1_200);
  }, []);

  const saveTitle = useCallback(() => {
    const title = titleRef.current?.value.trim() || note.title;
    if (title === note.title) return;
    onUpdateRef.current({ title, _noteId: note.id });
  }, [note.id, note.title]);

  const flushPendingSave = () => {
    if (saveTimerRef.current) {
      globalThis.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (dirtyRef.current) emitSave();
    else saveTitle();
  };
  const flushPendingSaveRef = useRef(flushPendingSave);
  flushPendingSaveRef.current = flushPendingSave;
  useFlushOnUnmount(flushPendingSave);

  useImperativeHandle(forwardedRef, () => ({
    flushSave: () => flushPendingSaveRef.current(),
    discardPending: () => {
      if (saveTimerRef.current) {
        globalThis.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      dirtyRef.current = false;
      ownContentRef.current.handOver(viewRef.current?.state.doc.toString() ?? null);
    },
    acknowledgeSave: (ack) => {
      ownContentRef.current.acknowledge(ack);
    },
    getSnapshot: () => {
      const view = viewRef.current;
      if (!view) return null;
      const markdownText = view.state.doc.toString();
      return {
        content: markdownText,
        contentText: currentSearchText(markdownText),
        title: titleRef.current?.value || note.title,
      };
    },
    isReady: () => !!viewRef.current,
      getAgentSelection: () => { const view = viewRef.current; return view ? view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to) : ""; },
      applyAgentEdits: (original, edits, provenance) => {
        const view = viewRef.current;
        if (!view || !editable || view.state.doc.toString() !== original) return false;
        try {
          const changes = agentMarkdownChanges(original, edits, provenance);
          view.dispatch({ changes, userEvent: "input.agent", annotations: isolateHistory.of("full") });
          return true;
        } catch { return false; }
      },
    insertMarkdownAtCursor: (markdownText: string) => {
      const view = viewRef.current;
      if (!view || !editable) return false;
      const selection = view.state.selection.main;
      const from = selection.from;
      const to = selection.to;
      view.dispatch({
        changes: { from, to, insert: markdownText },
        selection: { anchor: from + markdownText.length },
        scrollIntoView: true,
      });
      view.focus();
      return true;
    },
    appendMarkdown: (markdownText: string) => {
      const view = viewRef.current;
      if (!view || !editable) return false;
      const insert = (view.state.doc.length > 0 ? "\n\n" : "") + markdownText;
      view.dispatch({
        changes: { from: view.state.doc.length, insert },
        selection: { anchor: view.state.doc.length + insert.length },
      });
      return true;
    },
    undoLastEdit: () => Boolean(viewRef.current && editable) && undo(viewRef.current!),
    getDocumentLines: () => viewRef.current && parseMarkdownLines(viewRef.current.state.doc.toString()),
    revealLineRange: (range) => {
      const reveal = () => Boolean(viewRef.current) && revealCodeMirrorLines(viewRef.current!, range);
      if (!previewActiveRef.current) return reveal();
      setPreviewMarkdown(null);
      requestAnimationFrame(reveal);
      return true;
    },
    applyLineEdits: (edits) => Boolean(viewRef.current) && applyCodeMirrorLineEdits(viewRef.current!, edits),
    isShared: sharedText.isShared,
  }), [currentSearchText, editable]);

  useEffect(() => {
    if (!hostRef.current || viewRef.current) return;

    setSourceCharacters(initialMarkdown.length);

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged) notifyEditorContentChanged(note.id);
      if (!update.docChanged || isSettingContentRef.current) return;
      onLocalUpdateRef.current?.({
        title: note.title,
        ...(hasEditorSplitMirrorSubscribers() ? { content: update.state.doc.toString() } : {}),
        _noteId: note.id,
      });
      contentVersionRef.current += 1;
      dirtyRef.current = true;
      latestAnalysisVersionRef.current = -1;
      const nextLength = update.state.doc.length;
      if (charCountTimerRef.current) globalThis.clearTimeout(charCountTimerRef.current);
      charCountTimerRef.current = globalThis.setTimeout(() => {
        charCountTimerRef.current = null;
        setSourceCharacters(nextLength);
      }, 150);
      scheduleSave();
      scheduleAnalysis();
    });

    const state = EditorState.create({
      doc: initialMarkdown,
      extensions: [
        sharedText.extension,
        lineNumbers(),
        history(),
        drawSelection(),
        dropCursor(),
        highlightActiveLine(),
        bracketMatching(),
        highlightSelectionMatches(),
        baseTheme,
        themeCompartmentRef.current.of(isDarkMode() ? oneDark : []),
        editableCompartmentRef.current.of([
          EditorView.editable.of(editable),
          EditorState.readOnly.of(!editable),
        ]),
        performanceCompartmentRef.current.of(performanceExtensions(runtimeDecision.mode, i18n.resolvedLanguage || i18n.language)),
        ...internalMarkdownMarkerExtensions,
        EditorView.contentAttributes.of({
          spellcheck: "false",
          autocapitalize: "off",
          autocorrect: "off",
          "aria-label": t("markdown.largeDocument.editorLabel", {
            defaultValue: "大文档 CodeMirror 视口编辑器",
          }),
        }),
        placeholder(t("tiptap.placeholder", { defaultValue: "开始写点什么..." })),
        keymap.of([
          {
            key: "Mod-s",
            preventDefault: true,
            run: () => {
              if (saveTimerRef.current) globalThis.clearTimeout(saveTimerRef.current);
              saveTimerRef.current = null;
              emitSaveRef.current();
              return true;
            },
          },
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        EditorView.domEventHandlers({
          blur: () => {
            if (dirtyRef.current) {
              if (saveTimerRef.current) globalThis.clearTimeout(saveTimerRef.current);
              saveTimerRef.current = null;
              emitSaveRef.current();
            }
            return false;
          },
        }),
        updateListener,
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    scheduleAnalysis(0);
    notifyEditorContentChanged(note.id);

    return () => {
      view.destroy();
      if (viewRef.current === view) viewRef.current = null;
    };
    // The editor is mounted once; note/runtime changes are applied through compartments and effects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: editableCompartmentRef.current.reconfigure([
        EditorView.editable.of(editable),
        EditorState.readOnly.of(!editable),
      ]),
    });
  }, [editable]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: performanceCompartmentRef.current.reconfigure(
        performanceExtensions(runtimeDecision.mode, i18n.resolvedLanguage || i18n.language),
      ),
    });
  }, [runtimeDecision.mode, i18n.resolvedLanguage, i18n.language]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const applyTheme = () => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: themeCompartmentRef.current.reconfigure(isDarkMode() ? oneDark : []),
      });
    };
    const observer = new MutationObserver(applyTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  // 版本号单独变化时跟上新版本号；须排在下面的正文同步之前。
  useEffect(() => {
    ownContentRef.current.observe(note.id, note.content, note.version);
  }, [note.id, note.content, note.version]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (sharedText.isShared()) {
      // 正文以共享文档为准，写回来的 note.content 只是它存下的一份。
      if (titleRef.current && document.activeElement !== titleRef.current) titleRef.current.value = note.title;
      return;
    }
    const noteChanged = lastNoteIdRef.current !== note.id;

    if (noteChanged) {
      unfoldAll(view);
      if (saveTimerRef.current) globalThis.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      dirtyRef.current = false;
      lastNoteIdRef.current = note.id;
    }

    // 写回的是本编辑器早先发出的旧正文时保留现状（块级保存的确认会晚于后续的发出）。
    if (noteChanged || (!dirtyRef.current && !ownContentRef.current.isStaleEcho(note, view, view.composing))) {
      const current = view.state.doc.toString();
      if (current !== initialMarkdown) {
        isSettingContentRef.current = true;
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: initialMarkdown },
          selection: { anchor: 0 },
        });
        isSettingContentRef.current = false;
      }
      contentVersionRef.current += 1;
      latestAnalysisVersionRef.current = -1;
      setSourceCharacters(initialMarkdown.length);
      scheduleAnalysis(0);
      ownContentRef.current.adopt(note, view);
      sharedText.loaded(view.state.doc.toString());
    }

    // 预览只在进入时取一次全文快照；切换笔记时必须替换旧快照，避免串文档。
    if (noteChanged && previewActiveRef.current) setPreviewMarkdown(initialMarkdown);

    if (titleRef.current && (noteChanged || document.activeElement !== titleRef.current)) {
      titleRef.current.value = note.title;
    }
  }, [initialMarkdown, note.id, note.title, scheduleAnalysis, sharedText]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !yDoc) return;
    return sharedText.connect({ view, noteId: note.id, doc: yDoc, awareness });
  }, [note.id, yDoc, awareness, sharedText]);

  useEffect(() => {
    onEditorReady?.((position: number) => {
      if (previewActiveRef.current && previewRootRef.current) {
        scrollMarkdownPreviewToPosition(previewRootRef.current, position);
        return;
      }
      const view = viewRef.current;
      if (!view) return;
      const clamped = Math.max(0, Math.min(view.state.doc.length, position));
      view.dispatch({
        selection: { anchor: clamped },
        effects: EditorView.scrollIntoView(clamped, { y: "start", yMargin: 40 }),
      });
      view.focus();
    });
  }, [onEditorReady]);

  useEffect(() => {
    const query = searchQuery?.trim();
    const view = viewRef.current;
    if (!query || !view) return;
    const documentText = view.state.doc.toString();
    const index = documentText.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
    if (index < 0) return;
    view.dispatch({
      selection: { anchor: index, head: index + query.length },
      effects: EditorView.scrollIntoView(index, { y: "center" }),
    });
    view.focus();
  }, [note.id, searchQuery]);

  useEffect(() => () => {
    if (saveTimerRef.current) globalThis.clearTimeout(saveTimerRef.current);
    if (analysisTimerRef.current) globalThis.clearTimeout(analysisTimerRef.current);
    if (charCountTimerRef.current) globalThis.clearTimeout(charCountTimerRef.current);
  }, []);

  const findRootRef = useRef<HTMLDivElement>(null);
  useEditorFind(findRootRef, () => {
    const reveal = () => { if (viewRef.current) openSearchPanel(viewRef.current); };
    if (previewMarkdown === null) return reveal();
    setPreviewMarkdown(null);
    requestAnimationFrame(reveal);
  });

  const showPreview = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    setPreviewMarkdown(view.state.doc.toString());
  }, []);

  const showSource = useCallback(() => {
    setPreviewMarkdown(null);
    globalThis.requestAnimationFrame?.(() => viewRef.current?.focus());
  }, []);

  const handlePreviewTaskCheckboxChange = useCallback((taskIndex: number, checked: boolean) => {
    const view = viewRef.current;
    if (!view || !editable) return;
    const currentMarkdown = view.state.doc.toString();
    const change = getMarkdownTaskCheckboxChange(currentMarkdown, taskIndex, checked);
    if (!change) return;
    view.dispatch({ changes: { from: change.from, to: change.to, insert: change.insert } });
    setPreviewMarkdown(applyMarkdownTaskCheckboxChange(currentMarkdown, change));
  }, [editable]);

  const lightweight = runtimeDecision.mode === "lightweight-edit";
  const modeTitle = lightweight
    ? t("markdown.largeDocument.lightweightMode", { defaultValue: "大文档轻量编辑模式" })
    : t("markdown.largeDocument.viewportMode", { defaultValue: "大文档视口优化模式" });
  const modeDescription = lightweight
    ? t("markdown.largeDocument.lightweightModeDesc", {
        defaultValue: "已关闭语法高亮和实时预览；目录、字数和搜索文本在后台线程计算。正文仍可编辑并自动保存。",
      })
    : t("markdown.largeDocument.viewportModeDesc", {
        defaultValue: "CodeMirror 仅绘制可见区域，目录、字数和搜索文本在后台线程计算。",
      });

  return (
    <div ref={findRootRef} tabIndex={-1} className="flex h-full min-h-0 flex-col bg-app-bg">
      <div className={cn(
        "border-b px-4 py-3 md:px-8",
        lightweight
          ? "border-amber-300/60 bg-amber-500/10 text-amber-800 dark:border-amber-500/30 dark:text-amber-200"
          : "border-blue-300/60 bg-blue-500/8 text-blue-800 dark:border-blue-500/30 dark:text-blue-200",
      )}>
        <div className="flex items-start gap-2.5">
          {lightweight
            ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            : <Gauge className="mt-0.5 h-4 w-4 shrink-0" />}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
              <span>{modeTitle}</span>
              <span className="rounded-full border border-current px-2 py-0.5 text-[10px] font-medium opacity-80">
                {formatLargeMarkdownSize(sourceCharacters || initialMarkdown.length)}
              </span>
            </div>
            <p className="mt-1 text-xs leading-5 opacity-90">{modeDescription}</p>
          </div>
        </div>
      </div>

      <div className="px-4 pb-2 pt-4 md:px-8 md:pt-6">
        <input
          ref={titleRef}
          defaultValue={note.title}
          onBlur={saveTitle}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              viewRef.current?.focus();
            }
          }}
          readOnly={!editable}
          spellCheck={false}
          className="w-full bg-transparent text-2xl font-bold text-tx-primary outline-none placeholder:text-tx-tertiary/60 md:text-3xl"
          placeholder={t("tiptap.titlePlaceholder", { defaultValue: "无标题" })}
        />
        {!isGuest && (
          <div className="mt-2">
            <TagInput
              noteId={note.id}
              noteTags={note.tags || []}
              onTagsChange={onTagsChange}
            />
          </div>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col px-4 pb-2 md:px-8">
        <div className="mb-2 flex items-center gap-2 text-[11px] text-tx-tertiary">
          <span className="inline-flex items-center gap-1 rounded-md border border-app-border bg-app-surface px-2 py-1">
            <FileText size={12} />
            Markdown
          </span>
          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/30 bg-emerald-500/10 px-2 py-1 text-emerald-700 dark:text-emerald-300">
            <ShieldCheck size={12} />
            {t("markdown.largeDocument.viewportRendering", { defaultValue: "CodeMirror 视口渲染" })}
          </span>
          {analysisPending && (
            <span className="animate-pulse">
              {t("markdown.largeDocument.analyzing", { defaultValue: "后台分析中…" })}
            </span>
          )}
          <div className="ml-auto inline-flex rounded-md border border-app-border bg-app-surface p-0.5">
            <button
              type="button"
              aria-pressed={previewMarkdown === null}
              onClick={showSource}
              className={cn(
                "inline-flex items-center gap-1 rounded px-2 py-1 transition-colors",
                previewMarkdown === null ? "bg-app-hover text-tx-primary" : "hover:text-tx-primary",
              )}
            >
              <Code2 size={12} />
              {t("markdown.source", { defaultValue: "源代码" })}
            </button>
            <button
              type="button"
              aria-pressed={previewMarkdown !== null}
              onClick={showPreview}
              className={cn(
                "inline-flex items-center gap-1 rounded px-2 py-1 transition-colors",
                previewMarkdown !== null ? "bg-app-hover text-tx-primary" : "hover:text-tx-primary",
              )}
            >
              <Eye size={12} />
              {t("markdown.preview.title", { defaultValue: "预览" })}
            </button>
          </div>
        </div>

        <div
          ref={hostRef}
          data-large-markdown-source
          hidden={previewMarkdown !== null}
          className={cn(
            "min-h-0 flex-1 overflow-hidden rounded-xl border border-app-border bg-app-surface text-tx-primary",
            "focus-within:border-accent-primary/60 focus-within:ring-2 focus-within:ring-accent-primary/15",
            previewMarkdown !== null && "hidden",
            !editable && "opacity-90",
          )}
        />
        {previewMarkdown !== null && (
          <div
            data-large-markdown-preview
            className="min-h-0 flex-1 overflow-hidden rounded-xl border border-app-border bg-app-surface"
          >
            <MarkdownPreview
              markdown={previewMarkdown}
              noteId={isGuest ? undefined : note.id}
              containerRef={previewRootRef}
              className="h-full"
              onTaskCheckboxChange={editable ? handlePreviewTaskCheckboxChange : undefined}
            />
          </div>
        )}
      </div>

      <div className="flex items-center gap-3 border-t border-app-border/60 px-4 py-1.5 text-[11px] text-tx-tertiary md:px-8">
        <span>
          {sourceCharacters.toLocaleString()} {t("tiptap.chars", { defaultValue: "字符" })}
        </span>
        <span className="opacity-60">·</span>
        <span>
          {stats.words.toLocaleString()} {t("tiptap.words", { defaultValue: "字词" })}
        </span>
        <span className="opacity-60">·</span>
        <span>
          {previewMarkdown === null
            ? t("markdown.largeDocument.sourceMode", { defaultValue: "源代码" })
            : t("markdown.largeDocument.snapshotPreview", { defaultValue: "快照预览" })}
        </span>
        <span className="ml-auto opacity-60">
          {yDoc
            ? t("markdown.largeDocument.collaborationDebounced", { defaultValue: "协作同步（节流）" })
            : t("markdown.largeDocument.autoSave", { defaultValue: "自动保存" })}
        </span>
      </div>
    </div>
  );
});

LargeMarkdownSafeEditor.displayName = "LargeMarkdownSafeEditor";

export default LargeMarkdownSafeEditor;
