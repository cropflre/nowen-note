import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Contrast,
  Copy,
  Download,
  FileText,
  Image as ImageIcon,
  Loader2,
  Play,
  Plus,
  Presentation,
  Printer,
  Sparkles,
  StickyNote,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import type {
  NoteEditorHandle,
  NoteEditorHeading,
  NoteEditorProps,
} from "@/components/editors/types";
import { useFlushOnUnmount } from "@/components/editors/useFlushOnUnmount";
import { useNarrowEditor } from "@/components/editors/useNarrowEditor";
import {
  PPT_LAYOUTS,
  PPT_THEMES,
  createSlide,
  extractPptPlainText,
  outlineTextToPptDeck,
  parsePptDeckJson,
  parsePptx,
  serializePptDeckJson,
  type PptDeckIR,
  type PptLayoutId,
  type PptSlide,
  type PptThemeId,
} from "@/office";
import { exportPptDeckToFile, pickPptxFile } from "@/lib/pptNoteService";
import { api } from "@/lib/api";
import { EditorOwnContent } from "@/lib/editorOwnContent";
import { stabilizeNoteContentForPersistence } from "@/lib/noteContentPersistence";
import SlideCanvasView from "@/components/SlideCanvasView";
import { isShortcutForOthers } from "@/lib/shortcutOwner";
import {
  shouldSkipTitleChange,
  shouldSyncTitleValue,
} from "@/lib/titleIme";
import { toast } from "@/lib/toast";
import "./PptDocumentEditor.css";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

const SAVE_DEBOUNCE_MS = 500;
const HIGH_CONTRAST_LS_KEY = "nowen.ppt_editor.high_contrast";

function readHighContrastPref(): boolean {
  try {
    return localStorage.getItem(HIGH_CONTRAST_LS_KEY) === "1";
  } catch {
    return false;
  }
}

function layoutLabel(layout: PptLayoutId): string {
  return PPT_LAYOUTS.find((l) => l.id === layout)?.label || "标题与要点";
}

function displayLayoutLabel(t: TFunction, layout: PptLayoutId): string {
  return t(`pptEditor.layouts.${layout}`);
}

const PptDocumentEditor = forwardRef<NoteEditorHandle, NoteEditorProps>(function PptDocumentEditor(
  {
    note,
    onUpdate,
    onLocalUpdate,
    onHeadingsChange,
    onEditorReady,
    editable = true,
  },
  ref,
) {
  const { t } = useTranslation();
  const [title, setTitle] = useState(note.title || "");
  const [deck, setDeck] = useState<PptDeckIR>(() => parsePptDeckJson(note.content, note.title));
  const [activeIndex, setActiveIndex] = useState(0);
  const [showNotes, setShowNotes] = useState(false);
  const [highContrast, setHighContrast] = useState<boolean>(readHighContrastPref);
  const [presenting, setPresenting] = useState(false);
  const [presentShowNotes, setPresentShowNotes] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [showOutlineModal, setShowOutlineModal] = useState(false);
  const [outlineDraft, setOutlineDraft] = useState("");
  const [liveStatus, setLiveStatus] = useState("");

  const titleRef = useRef(title);
  const deckRef = useRef(deck);
  const activeIndexRef = useRef(activeIndex);
  const undoStackRef = useRef<PptDeckIR[]>([]);
  const noteIdRef = useRef(note.id);
  const composingRef = useRef(false);
  const pendingTimerRef = useRef<number | null>(null);
  const pendingDirtyRef = useRef(false);
  const ownContentRef = useRef(new EditorOwnContent());
  const ownerRef = useRef({});
  const seenContentRef = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrowEditor(rootRef, 820);
  const imageInputRef = useRef<HTMLInputElement>(null);

  titleRef.current = title;
  deckRef.current = deck;
  activeIndexRef.current = activeIndex;

  const emitSave = useCallback(
    (nextDeck: PptDeckIR, nextTitle: string) => {
      const content = serializePptDeckJson(nextDeck);
      const contentText = extractPptPlainText(nextDeck);
      // 父组件写回的是规范化后的正文，两种形式都要认得出来。
      let echoed = content;
      try { echoed = stabilizeNoteContentForPersistence(content, "ppt-json"); } catch { /* 父组件会拒绝保存，不会有回声 */ }
      onUpdate({
        title: nextTitle,
        content,
        contentText,
        _noteId: noteIdRef.current,
        _saveGeneration: ownContentRef.current.emit(noteIdRef.current, ownerRef.current, content, echoed),
      });
    },
    [onUpdate],
  );

  const flushPendingSave = useCallback(() => {
    if (pendingTimerRef.current) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    if (!pendingDirtyRef.current) return;
    pendingDirtyRef.current = false;
    emitSave(deckRef.current, titleRef.current);
  }, [emitSave]);
  const flushPendingSaveRef = useRef(flushPendingSave);
  flushPendingSaveRef.current = flushPendingSave;

  // 版本号单独变化时跟上新版本号；须排在下面的正文同步之前。
  useEffect(() => {
    ownContentRef.current.observe(note.id, note.content, note.version);
  }, [note.id, note.content, note.version]);

  // 同步外部 note 切换或刷新
  useEffect(() => {
    const noteChanged = noteIdRef.current !== note.id;
    const opening = seenContentRef.current === null;
    const contentChanged = seenContentRef.current !== note.content;
    seenContentRef.current = note.content;
    if (noteChanged) {
      flushPendingSaveRef.current();
      noteIdRef.current = note.id;
      setTitle(note.title || "");
      setPresenting(false);
    } else if (
      !pendingDirtyRef.current &&
      shouldSyncTitleValue({
        inputValue: titleRef.current,
        noteTitle: note.title || "",
        isComposing: composingRef.current,
      })
    ) {
      setTitle(note.title || "");
    }

    if (!noteChanged && !contentChanged) return;
    const incoming = { id: note.id, content: note.content, version: note.version };
    // 写回的是本编辑器早先发出的旧正文时保留现状，否则会丢掉之后的修改。
    if (!noteChanged && ownContentRef.current.isStaleEcho(incoming, ownerRef.current, pendingDirtyRef.current)) return;
    ownContentRef.current.adopt(incoming, ownerRef.current);
    if (!noteChanged && (opening || note.content === serializePptDeckJson(deckRef.current))) return;

    // 另一台设备、另一个窗口或版本恢复改了内容：不跟上的话，下一次保存会把那边的改动盖掉。
    if (pendingTimerRef.current) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    pendingDirtyRef.current = false;
    undoStackRef.current = [];
    const shownSlideId = deckRef.current.slides[activeIndexRef.current]?.id;
    const next = parsePptDeckJson(note.content, note.title);
    deckRef.current = next;
    setDeck(next);
    setActiveIndex((index) => {
      if (noteChanged) return 0;
      const sameSlide = next.slides.findIndex((slide) => slide.id === shownSlideId);
      return sameSlide >= 0 ? sameSlide : Math.min(index, Math.max(0, next.slides.length - 1));
    });
  }, [note.id, note.title, note.content, note.version]);

  const scheduleSave = useCallback(
    (nextDeck: PptDeckIR, nextTitle: string) => {
      const content = serializePptDeckJson(nextDeck);
      const contentText = extractPptPlainText(nextDeck);
      onLocalUpdate?.({
        title: nextTitle,
        content,
        contentText,
        _noteId: noteIdRef.current,
      });
      pendingDirtyRef.current = true;
      if (pendingTimerRef.current) window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = window.setTimeout(() => flushPendingSaveRef.current(), SAVE_DEBOUNCE_MS);
    },
    [onLocalUpdate],
  );

  useFlushOnUnmount(flushPendingSave);

  useImperativeHandle(
    ref,
    () => ({
      flushSave: flushPendingSave,
      discardPending: () => {
        if (pendingTimerRef.current) {
          window.clearTimeout(pendingTimerRef.current);
          pendingTimerRef.current = null;
        }
        pendingDirtyRef.current = false;
        // 调用方已取走当前内容：之后外部写回的早先正文要能载入。
        ownContentRef.current.handOver(serializePptDeckJson(deckRef.current));
      },
      acknowledgeSave: (ack) => ownContentRef.current.acknowledge(ack),
      getSnapshot: () => ({
        title: titleRef.current,
        content: serializePptDeckJson(deckRef.current),
        contentText: extractPptPlainText(deckRef.current),
      }),
      getCurrentSection: () => {
        const slides = deckRef.current.slides;
        const idx = Math.min(activeIndexRef.current, Math.max(0, slides.length - 1));
        const s = slides[idx];
        if (!s) return null;
        const lines = [
          `第 ${idx + 1} 页：${s.title || layoutLabel(s.layout)}`,
          ...(s.subtitle ? [`副标题：${s.subtitle}`] : []),
          ...(s.bullets || []).filter(Boolean).map((b) => `- ${b}`),
          ...(s.rightBullets || []).filter(Boolean).map((b) => `- ${b}`),
          ...(s.notes ? [`演讲备注：${s.notes}`] : []),
        ];
        return { heading: `第 ${idx + 1} 页：${s.title || layoutLabel(s.layout)}`, text: lines.join("\n") };
      },
      appendMarkdown: (markdown: string) => {
        if (!editable) return false;
        const parsed = outlineTextToPptDeck(markdown, { title: titleRef.current, theme: deckRef.current.theme });
        if (!parsed.slides.length) return false;
        undoStackRef.current.push(structuredClone(deckRef.current));
        const next: PptDeckIR = {
          ...deckRef.current,
          slides: [...deckRef.current.slides, ...parsed.slides],
        };
        deckRef.current = next;
        setDeck(next);
        setActiveIndex(next.slides.length - parsed.slides.length);
        scheduleSave(next, titleRef.current);
        return true;
      },
      insertMarkdownAtCursor: (markdown: string) => {
        if (!editable) return false;
        const parsed = outlineTextToPptDeck(markdown, { title: titleRef.current, theme: deckRef.current.theme });
        if (!parsed.slides.length) return false;
        undoStackRef.current.push(structuredClone(deckRef.current));
        const insertAt = Math.min(activeIndexRef.current + 1, deckRef.current.slides.length);
        const slides = [...deckRef.current.slides];
        slides.splice(insertAt, 0, ...parsed.slides);
        const next: PptDeckIR = { ...deckRef.current, slides };
        deckRef.current = next;
        setDeck(next);
        setActiveIndex(insertAt);
        scheduleSave(next, titleRef.current);
        return true;
      },
      replaceSelectionWithMarkdown: (markdown: string) => {
        if (!editable) return false;
        const parsed = outlineTextToPptDeck(markdown, { title: titleRef.current, theme: deckRef.current.theme });
        if (!parsed.slides.length) return false;
        undoStackRef.current.push(structuredClone(deckRef.current));
        const next: PptDeckIR = {
          ...deckRef.current,
          slides: parsed.slides,
        };
        deckRef.current = next;
        setDeck(next);
        setActiveIndex(0);
        scheduleSave(next, titleRef.current);
        return true;
      },
      undoLastEdit: () => {
        if (!editable || undoStackRef.current.length === 0) return false;
        const prev = undoStackRef.current.pop()!;
        deckRef.current = prev;
        setDeck(prev);
        setActiveIndex((idx) => Math.min(idx, Math.max(0, prev.slides.length - 1)));
        scheduleSave(prev, titleRef.current);
        return true;
      },
    }),
    [editable, flushPendingSave, scheduleSave],
  );

  // 将每页幻灯片同步到右侧“大纲”面板，支持点击跳转
  useEffect(() => {
    if (!onHeadingsChange) return;
    const headings: NoteEditorHeading[] = deck.slides.map((s, idx) => ({
      id: `ppt-slide-${s.id}`,
      level: s.layout === "cover" || s.layout === "section" ? 1 : 2,
      text: `${idx + 1}. ${s.title || displayLayoutLabel(t, s.layout)}`,
      pos: idx,
    }));
    onHeadingsChange(headings);
  }, [deck.slides, onHeadingsChange, t]);

  useEffect(() => {
    onEditorReady?.((pos: number) => {
      if (Number.isInteger(pos) && pos >= 0) {
        setActiveIndex(Math.min(pos, Math.max(0, deckRef.current.slides.length - 1)));
      }
    });
  }, [onEditorReady]);

  const safeActiveIndex = Math.min(activeIndex, Math.max(0, deck.slides.length - 1));
  const currentSlide = deck.slides[safeActiveIndex] || deck.slides[0];
  // 只读时不能把高对比配色写进演示文稿，只改这里的显示。
  const shownTheme: PptThemeId = highContrast && !editable ? "high-contrast" : deck.theme;

  const updateDeck = useCallback(
    (updater: (prev: PptDeckIR) => PptDeckIR, announce?: string) => {
      setDeck((prev) => {
        const next = updater(prev);
        deckRef.current = next;
        scheduleSave(next, titleRef.current);
        return next;
      });
      if (announce) setLiveStatus(announce);
    },
    [scheduleSave],
  );

  const patchCurrentSlide = useCallback(
    (patch: Partial<PptSlide>) => {
      updateDeck((prev) => ({
        ...prev,
        slides: prev.slides.map((s, idx) => (idx === safeActiveIndex ? { ...s, ...patch } : s)),
      }));
    },
    [safeActiveIndex, updateDeck],
  );

  const addNewSlide = useCallback(
    (layout: PptLayoutId = "title-body") => {
      const created = createSlide(layout);
      const insertAt = safeActiveIndex + 1;
      updateDeck(
        (prev) => {
          const nextSlides = [...prev.slides];
          nextSlides.splice(insertAt, 0, created);
          return { ...prev, slides: nextSlides };
        },
        t("pptEditor.slideAdded", { index: insertAt + 1 }),
      );
      setActiveIndex(insertAt);
    },
    [safeActiveIndex, updateDeck, t],
  );

  const duplicateCurrentSlide = useCallback(() => {
    if (!currentSlide) return;
    const copy = createSlide(currentSlide.layout, {
      ...currentSlide,
      id: undefined,
      title: currentSlide.title ? t("pptEditor.slideCopyName", { title: currentSlide.title }) : t("pptEditor.untitledCopy"),
    });
    const insertAt = safeActiveIndex + 1;
    updateDeck(
      (prev) => {
        const nextSlides = [...prev.slides];
        nextSlides.splice(insertAt, 0, copy);
        return { ...prev, slides: nextSlides };
      },
      t("pptEditor.slideCopied", { index: insertAt + 1 }),
    );
    setActiveIndex(insertAt);
  }, [currentSlide, safeActiveIndex, updateDeck, t]);

  const moveCurrentSlide = useCallback(
    (delta: -1 | 1) => {
      const target = safeActiveIndex + delta;
      if (target < 0 || target >= deck.slides.length) return;
      updateDeck(
        (prev) => {
          const nextSlides = [...prev.slides];
          const [moved] = nextSlides.splice(safeActiveIndex, 1);
          nextSlides.splice(target, 0, moved);
          return { ...prev, slides: nextSlides };
        },
        t("pptEditor.slideMoved", { index: target + 1 }),
      );
      setActiveIndex(target);
    },
    [deck.slides.length, safeActiveIndex, updateDeck, t],
  );

  const deleteCurrentSlide = useCallback(() => {
    if (deck.slides.length <= 1) {
      toast.info(t("pptEditor.minimumSlide"));
      return;
    }
    const nextIdx = Math.max(0, safeActiveIndex - 1);
    updateDeck(
      (prev) => ({
        ...prev,
        slides: prev.slides.filter((_, idx) => idx !== safeActiveIndex),
      }),
      t("pptEditor.slideDeleted", { index: safeActiveIndex + 1 }),
    );
    setActiveIndex(nextIdx);
  }, [deck.slides.length, safeActiveIndex, updateDeck, t]);

  const toggleHighContrast = () => {
    setHighContrast((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(HIGH_CONTRAST_LS_KEY, next ? "1" : "0");
      } catch {
        // ignore
      }
      if (next && editable) {
        updateDeck((d) => ({ ...d, theme: "high-contrast" }), t("pptEditor.highContrastEnabled"));
      } else if (next) {
        setLiveStatus(t("pptEditor.highContrastEnabled"));
      } else {
        setLiveStatus(t("pptEditor.highContrastDisabled"));
      }
      return next;
    });
  };

  // F5 快捷进入全屏放映；放映态下支持全键盘切页与退出
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (presenting) {
        if (e.key === "Escape") {
          e.preventDefault();
          setPresenting(false);
        } else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
          e.preventDefault();
          setActiveIndex((idx) => Math.min(deckRef.current.slides.length - 1, idx + 1));
        } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
          e.preventDefault();
          setActiveIndex((idx) => Math.max(0, idx - 1));
        } else if (e.key === "Home") {
          e.preventDefault();
          setActiveIndex(0);
        } else if (e.key === "End") {
          e.preventDefault();
          setActiveIndex(Math.max(0, deckRef.current.slides.length - 1));
        } else if (e.key.toLowerCase() === "n") {
          setPresentShowNotes((v) => !v);
        }
        return;
      }
      if (e.key === "F5" && !isShortcutForOthers(e, rootRef.current, ".ppt-editor-root")) {
        e.preventDefault();
        setPresenting(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [presenting]);

  const handleImportPptx = async () => {
    if (!editable || busyAction) return;
    const file = await pickPptxFile();
    if (!file) return;
    setBusyAction("import");
    try {
      const parsed = await parsePptx(file);
      updateDeck(() => parsed, t("pptEditor.slidesImported", { count: parsed.slides.length }));
      setActiveIndex(0);
      toast.success(t("pptEditor.slidesImported", { count: parsed.slides.length }));
    } catch (err) {
      toast.error((err instanceof Error && err.message) || t("pptEditor.importFailed"));
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportPptx = async () => {
    if (busyAction) return;
    setBusyAction("export");
    try {
      if (await exportPptDeckToFile(deckRef.current, titleRef.current || "演示文稿") === "canceled") return;
      toast.success(t("pptEditor.exported"));
    } catch (err) {
      toast.error((err instanceof Error && err.message) || t("pptEditor.exportFailed"));
    } finally {
      setBusyAction(null);
    }
  };

  const handleImageFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !editable) return;
    setBusyAction("image");
    try {
      let imageUrl = "";
      if (note.id) {
        const uploaded = await api.attachments.upload(note.id, file);
        imageUrl = uploaded.url;
      } else {
        imageUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => reject(new Error(t("pptEditor.imageReadFailed")));
          reader.readAsDataURL(file);
        });
      }
      patchCurrentSlide({
        layout: "text-image",
        imageUrl,
        imageAlt: file.name.replace(/\.[^.]+$/, ""),
      });
      toast.success(t("pptEditor.imageInserted"));
    } catch (err) {
      toast.error((err instanceof Error && err.message) || t("pptEditor.imageInsertFailed"));
    } finally {
      setBusyAction(null);
    }
  };

  const handleApplyOutline = () => {
    if (!outlineDraft.trim()) return;
    const generated = outlineTextToPptDeck(outlineDraft, {
      title: titleRef.current || "演示文稿",
      theme: deckRef.current.theme,
    });
    updateDeck(() => generated, t("pptEditor.generatedFromOutline", { count: generated.slides.length }));
    setActiveIndex(0);
    setShowOutlineModal(false);
    setOutlineDraft("");
    toast.success(t("pptEditor.slidesGenerated", { count: generated.slides.length }));
  };

  const totalTextCount = useMemo(() => extractPptPlainText(deck).length, [deck]);

  return (
    <div ref={rootRef} className="ppt-editor-root" data-narrow={narrow} data-high-contrast={highContrast ? "true" : "false"}>
      {/* 无障碍状态播报 */}
      <div className="sr-only" role="status" aria-live="polite">
        {liveStatus}
      </div>

      {/* 隐藏图片上传选择器 */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => void handleImageFileSelected(e)}
        aria-hidden="true"
      />

      {/* 紧凑双行工具栏 */}
      <div className="ppt-toolbar" role="toolbar" aria-label={t("pptEditor.toolbar")}>
        <div className="ppt-toolbar-row">
          <div className="ppt-toolbar-group">
            <span className="ppt-badge">
              <Presentation size={14} />
              PPT
            </span>
            {editable && (
              <>
                <button
                  type="button"
                  className="ppt-btn"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleImportPptx()}
                  title={t("pptEditor.importTitle")}
                >
                  {busyAction === "import" ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                  {t("pptEditor.import")}
                </button>
                <button
                  type="button"
                  className="ppt-btn"
                  disabled={Boolean(busyAction)}
                  onClick={() => setShowOutlineModal((v) => !v)}
                  aria-expanded={showOutlineModal}
                  title={t("pptEditor.outlineGenerateTitle")}
                >
                  <Sparkles size={14} />
                  {t("pptEditor.outlineGenerate")}
                </button>
              </>
            )}
            <button
              type="button"
              className="ppt-btn"
              disabled={Boolean(busyAction)}
              onClick={() => void handleExportPptx()}
              title={t("pptEditor.exportTitle")}
            >
              {busyAction === "export" ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {t("pptEditor.export")}
            </button>
            <button
              type="button"
              className="ppt-btn"
              onClick={() => window.print()}
              title={t("pptEditor.printTitle")}
            >
              <Printer size={14} />
              {t("pptEditor.print")}
            </button>
            <button
              type="button"
              className="ppt-btn ppt-btn-primary"
              onClick={() => setPresenting(true)}
              title={t("pptEditor.presentTitle")}
            >
              <Play size={14} />
              {t("pptEditor.present")}
            </button>
          </div>

          <div className="ppt-toolbar-group">
            <select
              aria-label={t("pptEditor.chooseTheme")}
              className="ppt-select ppt-select-theme"
              value={deck.theme}
              disabled={!editable}
              onChange={(e) => {
                const nextTheme = e.target.value as PptThemeId;
                updateDeck((prev) => ({ ...prev, theme: nextTheme }), t("pptEditor.themeChanged", { theme: t(`pptEditor.themes.${nextTheme}`) }));
              }}
            >
              {Object.values(PPT_THEMES).map((item) => (
                <option key={item.id} value={item.id}>
                  {t(`pptEditor.themes.${item.id}`)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={`ppt-btn ${highContrast ? "ppt-btn-active" : ""}`}
              aria-pressed={highContrast}
              onClick={toggleHighContrast}
              title={t("pptEditor.accessibilityTitle")}
            >
              <Contrast size={14} />
              {t("pptEditor.accessibility")}
            </button>
          </div>
        </div>

        <div className="ppt-toolbar-row">
          <div className="ppt-toolbar-group">
            {editable && (
              <>
                <button
                  type="button"
                  className="ppt-btn"
                  onClick={() => addNewSlide("title-body")}
                >
                  <Plus size={14} />
                  {t("pptEditor.newSlide")}
                </button>
                <select
                  aria-label={t("pptEditor.chooseLayout")}
                  className="ppt-select ppt-select-layout"
                  value={currentSlide?.layout || "title-body"}
                  onChange={(e) => {
                    const nextLayout = e.target.value as PptLayoutId;
                    patchCurrentSlide({ layout: nextLayout });
                    setLiveStatus(t("pptEditor.layoutChanged", { layout: displayLayoutLabel(t, nextLayout) }));
                  }}
                >
                  {PPT_LAYOUTS.map((l) => (
                    <option key={l.id} value={l.id}>
                      {displayLayoutLabel(t, l.id)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="ppt-btn"
                  disabled={safeActiveIndex === 0}
                  onClick={() => moveCurrentSlide(-1)}
                  aria-label={t("pptEditor.moveUpAria")}
                  title={t("pptEditor.moveUpTitle")}
                >
                  <ArrowUp size={14} />
                  {t("pptEditor.moveUp")}
                </button>
                <button
                  type="button"
                  className="ppt-btn"
                  disabled={safeActiveIndex >= deck.slides.length - 1}
                  onClick={() => moveCurrentSlide(1)}
                  aria-label={t("pptEditor.moveDownAria")}
                  title={t("pptEditor.moveDownTitle")}
                >
                  <ArrowDown size={14} />
                  {t("pptEditor.moveDown")}
                </button>
                <button
                  type="button"
                  className="ppt-btn"
                  onClick={duplicateCurrentSlide}
                  aria-label={t("pptEditor.copyAria")}
                  title={t("pptEditor.copyTitle")}
                >
                  <Copy size={14} />
                  {t("pptEditor.copy")}
                </button>
                <button
                  type="button"
                  className="ppt-btn"
                  disabled={deck.slides.length <= 1}
                  onClick={deleteCurrentSlide}
                  aria-label={t("pptEditor.deleteAria")}
                  title={t("pptEditor.deleteTitle")}
                >
                  <Trash2 size={14} />
                  {t("pptEditor.delete")}
                </button>
                <button
                  type="button"
                  className="ppt-btn"
                  disabled={Boolean(busyAction)}
                  onClick={() => imageInputRef.current?.click()}
                  title={t("pptEditor.imageTitle")}
                >
                  <ImageIcon size={14} />
                  {t("pptEditor.image")}
                </button>
              </>
            )}
          </div>

          <div className="ppt-toolbar-group">
            <button
              type="button"
              className={`ppt-btn ${showNotes ? "ppt-btn-active" : ""}`}
              aria-expanded={showNotes}
              onClick={() => setShowNotes((v) => !v)}
            >
              <StickyNote size={14} />
              {t("pptEditor.speakerNotes")}
            </button>
          </div>
        </div>
      </div>

      {/* 从 Markdown / 大纲一键生成幻灯片面板 */}
      {showOutlineModal && editable && (
        <div className="border-b border-app-border bg-app-surface px-4 py-3 space-y-2 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-tx-primary">
              <FileText size={14} className="text-accent-primary" />
              {t("pptEditor.outlineHelp")}
            </div>
            <button
              type="button"
              className="ppt-btn"
              onClick={() => setShowOutlineModal(false)}
              aria-label={t("pptEditor.closeOutline")}
            >
              <X size={14} />
            </button>
          </div>
          <textarea
            value={outlineDraft}
            onChange={(e) => setOutlineDraft(e.target.value)}
            aria-label={t("pptEditor.pasteOutline")}
            rows={5}
            placeholder={t("pptEditor.outlinePlaceholder")}
            className="w-full rounded-lg border border-app-border bg-app-bg p-2.5 text-xs text-tx-primary outline-none focus:border-accent-primary"
          />
          <div className="flex items-center justify-end gap-2">
            <button type="button" className="ppt-btn" onClick={() => setShowOutlineModal(false)}>
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="ppt-btn ppt-btn-primary"
              disabled={!outlineDraft.trim()}
              onClick={handleApplyOutline}
            >
              {t("pptEditor.generateReplace")}
            </button>
          </div>
        </div>
      )}

      {/* 主编辑工作区 */}
      <div className="ppt-workspace">
        {/* 左侧幻灯片大纲列表 */}
        <aside className="ppt-sidebar" aria-label={t("pptEditor.sidebar")}>
          <div className="ppt-sidebar-header">
            <span>{t("pptEditor.slidesCount", { count: deck.slides.length })}</span>
            {editable && (
              <button
                type="button"
                className="ppt-btn"
                onClick={() => addNewSlide("title-body")}
                aria-label={t("pptEditor.addSlideAria")}
              >
                <Plus size={14} />
              </button>
            )}
          </div>
          <div
            className="ppt-slide-list"
            role="listbox"
            aria-label={t("pptEditor.slideList")}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((idx) => Math.min(deck.slides.length - 1, idx + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((idx) => Math.max(0, idx - 1));
              }
            }}
          >
            {deck.slides.map((slide, idx) => (
              <button
                key={slide.id}
                type="button"
                role="option"
                aria-selected={idx === safeActiveIndex}
                onClick={() => setActiveIndex(idx)}
                className="ppt-slide-thumb"
              >
                <div className="ppt-slide-thumb-meta">
                  <span>{String(idx + 1).padStart(2, "0")}</span>
                  <span>{displayLayoutLabel(t, slide.layout)}</span>
                </div>
                <div className="ppt-slide-thumb-title">{slide.title || t("pptEditor.untitledSlide")}</div>
              </button>
            ))}
          </div>
        </aside>

        {/* 中央 16:9 画布区 */}
        <div className="ppt-stage-column">
          <div className="ppt-doc-title-bar">
            <input
              type="text"
              value={title}
              readOnly={!editable}
              aria-label={t("pptEditor.documentTitle")}
              placeholder={t("pptEditor.documentTitlePlaceholder")}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={(e) => {
                composingRef.current = false;
                const nextTitle = e.currentTarget.value;
                setTitle(nextTitle);
                titleRef.current = nextTitle;
                if (nextTitle !== (note.title || "")) {
                  scheduleSave(deckRef.current, nextTitle);
                }
              }}
              onChange={(e) => {
                const nextTitle = e.target.value;
                setTitle(nextTitle);
                titleRef.current = nextTitle;
                if (
                  !shouldSkipTitleChange({
                    isComposing: composingRef.current,
                    eventIsComposing: (e.nativeEvent as InputEvent).isComposing,
                  })
                ) {
                  scheduleSave(deckRef.current, nextTitle);
                }
              }}
              className="ppt-doc-title-input"
            />
          </div>

          <div className="ppt-stage-scroll">
            {currentSlide && (
              <SlideCanvasView
                slide={currentSlide}
                slideIndex={safeActiveIndex}
                totalSlides={deck.slides.length}
                themeId={shownTheme}
                editable={editable}
                onPatchSlide={patchCurrentSlide}
                onPickImage={() => imageInputRef.current?.click()}
              />
            )}
          </div>

          {showNotes && currentSlide && (
            <div className="ppt-notes-bar">
              <label htmlFor="ppt-speaker-notes" className="block text-xs font-medium text-tx-secondary mb-1">
                {t("pptEditor.slideNotesLabel", { index: safeActiveIndex + 1 })}
              </label>
              <textarea
                id="ppt-speaker-notes"
                value={currentSlide.notes || ""}
                readOnly={!editable}
                rows={2}
                placeholder={t("pptEditor.slideNotesPlaceholder")}
                onChange={(e) => patchCurrentSlide({ notes: e.target.value })}
                className="w-full rounded-md border border-app-border bg-app-bg px-2.5 py-1.5 text-xs text-tx-primary outline-none focus:border-accent-primary resize-none"
              />
            </div>
          )}
        </div>
      </div>

      {/* 底部状态栏 */}
      <div className="ppt-statusbar">
        <span>
          {t("pptEditor.status", { index: safeActiveIndex + 1, total: deck.slides.length, chars: totalTextCount })}
        </span>
        <span>{t("pptEditor.shortcuts")}</span>
      </div>

      {/* 全屏放映模式 */}
      {presenting &&
        currentSlide &&
        createPortal(
          <div
            className="ppt-present-overlay"
            role="dialog"
            aria-modal="true"
            aria-label={t("pptEditor.fullscreen")}
          >
            <MobileBackClose onBack={() => setPresenting(false)} />
            <div className="sr-only" role="status" aria-live="polite">
              {t("pptEditor.slideAnnouncement", { index: safeActiveIndex + 1, total: deck.slides.length, title: currentSlide.title })}
            </div>

            <SlideCanvasView
              slide={currentSlide}
              slideIndex={safeActiveIndex}
              totalSlides={deck.slides.length}
              themeId={shownTheme}
              editable={false}
              presenting
            />

            {presentShowNotes && (
              <div className="mt-3 w-full max-w-3xl rounded-lg border border-slate-700 bg-slate-900/95 px-4 py-2.5 text-sm text-slate-200">
                <div className="text-xs font-semibold text-amber-300 mb-1">{t("pptEditor.speakerNotes")}</div>
                <div>{currentSlide.notes?.trim() || t("pptEditor.emptyNotes")}</div>
              </div>
            )}

            <div className="ppt-present-hud" role="toolbar" aria-label={t("pptEditor.presentControls")}>
              <button
                type="button"
                disabled={safeActiveIndex === 0}
                onClick={() => setActiveIndex((idx) => Math.max(0, idx - 1))}
                aria-label={t("pptEditor.prev")}
              >
                <ArrowLeft size={15} />
                {t("pptEditor.prev")}
              </button>
              <span className="px-2 text-xs tabular-nums">
                {safeActiveIndex + 1} / {deck.slides.length}
              </span>
              <button
                type="button"
                disabled={safeActiveIndex >= deck.slides.length - 1}
                onClick={() => setActiveIndex((idx) => Math.min(deck.slides.length - 1, idx + 1))}
                aria-label={t("pptEditor.next")}
              >
                {t("pptEditor.next")}
                <ArrowRight size={15} />
              </button>
              <button
                type="button"
                aria-pressed={presentShowNotes}
                onClick={() => setPresentShowNotes((v) => !v)}
              >
                <StickyNote size={14} />
                {t("pptEditor.notes")}
              </button>
              <button
                type="button"
                onClick={() => setPresenting(false)}
                aria-label={t("pptEditor.exitAria")}
              >
                <X size={15} />
                {t("pptEditor.exit")}
              </button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
});

export default PptDocumentEditor;
