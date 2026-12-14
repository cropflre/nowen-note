import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BookOpenText, Undo2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { NoteEditorHandle } from "@/components/editors/types";
import { Button } from "@/components/ui/button";
import type { EditorLineEdit } from "@/lib/editorLineModel";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";
import {
  findOverdueForeshadowings,
  normalizeRuleOverrides,
  normalizeWordList,
  parseChapterNumber,
  type ContextPackRequest,
  type LineRange,
  type NovelLine,
  type NovelRuleOverrides,
} from "@/lib/novelEngine";
import { novelStudioApi } from "@/lib/novelStudioApi";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { Note } from "@/types";
import BibleTab from "./BibleTab";
import DialogueTab from "./DialogueTab";
import LintTab from "./LintTab";
import {
  NovelStudioContext,
  type BibleSection,
  type LocateTarget,
  type NovelStudioValue,
  type NovelTab,
  type PackDraft,
  type PolishRequest,
} from "./novelStudioContext";
import { LEVEL_TONE, MiniButton, Tabs } from "./novelStudioUi";
import ProjectBar from "./ProjectBar";
import { readChapterLines, useChapterAnalysis } from "./useChapterAnalysis";
import { useNovelProject } from "./useNovelProject";
import WriterTab from "./WriterTab";
import { splitWords } from "./wordList";

/** 没有关联作品时，质检规则只保存在本机 */
const LOCAL_RULES_KEY = "nowen.novel.rules";
const NO_CHARACTERS: [] = [];
/** 换了作品，原来勾选的角色和伏笔就不存在了 */
const NO_REFERENCES = { pov: "", characters: null, foreshadowings: null, styleAnchors: null };
const FOCUSABLE = "button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), summary";

function readLocalRules(): NovelRuleOverrides {
  try {
    return normalizeRuleOverrides(JSON.parse(localStorage.getItem(LOCAL_RULES_KEY) || "{}"));
  } catch {
    return {};
  }
}

const isNarrow = () => window.matchMedia?.("(max-width: 767px)").matches ?? false;
const textOf = (lines: readonly NovelLine[]) => lines.map((line) => line.text).join("\n");

export interface NovelStudioPanelProps {
  /** 关闭后面板仍保留在页面里，写到一半的草稿和 AI 结果不会丢 */
  open: boolean;
  note: Note;
  editor: () => NoteEditorHandle | null;
  /** 所有写入都放在里面执行：编辑器临时只读时（手机阅读模式）由外层放开 */
  runWrite: (write: () => boolean) => boolean;
  canWrite: boolean;
  onOpenChange: (open: boolean) => void;
}

function NovelStudioPanel({ open, note, editor, runWrite, canWrite, onOpenChange }: NovelStudioPanelProps) {
  const { t } = useTranslation();
  const close = () => onOpenChange(false);
  const project = useNovelProject(note, open);
  const { detail, projectId, run } = project;

  /* ---------------------------------------------------------------- 规则与扫描 */

  const [localRules, setLocalRules] = useState(readLocalRules);
  const rules = detail ? detail.project.rules : localRules;
  const saveRules = useCallback(async (next: NovelRuleOverrides) => {
    const normalized = normalizeRuleOverrides(next);
    if (detail) return run((id) => novelStudioApi.update(id, { rules: normalized }));
    try {
      localStorage.setItem(LOCAL_RULES_KEY, JSON.stringify(normalized));
    } catch {
      // 存不下时至少本次有效
    }
    setLocalRules(normalized);
    return true;
  }, [detail, run]);

  // 严格模式点了立刻生效，再存进作品；只读成员的切换仅对自己本次有效
  const [strictChoice, setStrictChoice] = useState<{ projectId: string | null; value: boolean } | null>(null);
  const strictMode = strictChoice && strictChoice.projectId === projectId ? strictChoice.value : rules.strictMode ?? false;
  const setStrictMode = useCallback((value: boolean) => {
    const next = { projectId, value };
    setStrictChoice(next);
    if (detail ? !detail.project.canEdit : projectId !== null) return;
    void saveRules({ ...rules, strictMode: value })
      .then(() => setStrictChoice((latest) => (latest === next ? null : latest)));
  }, [detail, projectId, rules, saveRules]);

  const { scan, pending, scanNow } = useChapterAnalysis({
    note,
    editor,
    enabled: open,
    characters: detail ? detail.characters : NO_CHARACTERS,
    rules,
    strictMode,
  });

  /* ---------------------------------------------------------------- 页签 */

  const [tab, setTab] = useState<NovelTab>("lint");
  const [bibleSection, setBibleSection] = useState<BibleSection>("characters");
  const openBible = useCallback((section: BibleSection) => {
    setBibleSection(section);
    setTab("bible");
  }, []);
  const [polishRequest, setPolishRequest] = useState<PolishRequest | null>(null);
  const requestPolish = useCallback((range: LineRange | null) => {
    setPolishRequest(range && { noteId: note.id, range });
    if (range) setTab("writer");
  }, [note.id]);

  /* ---------------------------------------------------------------- 本章上下文 */

  const titleChapter = parseChapterNumber(note.title);
  const currentChapter = detail ? detail.project.currentChapter : null;
  const chapter = titleChapter ?? currentChapter;
  const [packs, setPacks] = useState<Record<string, { projectId: string | null; patch: Partial<PackDraft> } | undefined>>({});
  const filled = packs[note.id];
  const pack = useMemo((): PackDraft => ({
    chapterNumber: chapter,
    intent: "",
    extraBannedWords: "",
    ...NO_REFERENCES,
    ...filled?.patch,
    ...(filled?.projectId === projectId ? {} : NO_REFERENCES),
  }), [chapter, filled, projectId]);
  const setPack = useCallback((patch: Partial<PackDraft>) => {
    setPacks((all) => {
      const previous = all[note.id];
      return {
        ...all,
        [note.id]: {
          projectId,
          patch: { ...previous?.patch, ...(previous?.projectId === projectId ? {} : NO_REFERENCES), ...patch },
        },
      };
    });
  }, [note.id, projectId]);
  const packRequest = useMemo((): ContextPackRequest => ({
    chapterNumber: pack.chapterNumber,
    chapterTitle: note.title.trim().slice(0, 200) || undefined,
    intent: pack.intent.trim() || undefined,
    pov: pack.pov || undefined,
    characters: pack.characters || undefined,
    foreshadowings: pack.foreshadowings || undefined,
    styleAnchors: pack.styleAnchors || undefined,
    extraBannedWords: pack.extraBannedWords.trim() ? normalizeWordList(splitWords(pack.extraBannedWords)) : undefined,
  }), [note.title, pack]);

  /* ---------------------------------------------------------------- 定位与写入 */

  // 窄屏下面板盖住整个编辑器：定位后先让出画面，留一个按钮随时回来
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const locate = useCallback((target: LocateTarget, basis?: readonly NovelLine[]) => {
    const handle = editor();
    const lines = readChapterLines(note, handle);
    const expected = basis || (scan ? scan.lines : lines);
    const last = target.endLine ?? target.line;
    for (let line = target.line; line <= last; line += 1) {
      // 扫描之后又改过正文，行号可能已经错开，宁可重扫也不跳错地方
      if (!lines[line - 1] || !expected[line - 1] || lines[line - 1].text !== expected[line - 1].text) {
        scanNow();
        toast.info(t("novelStudio.locate.changed"));
        return;
      }
    }
    const column = target.column ?? 1;
    const match = last === target.line && target.match ? target.match : "";
    const exact = match && lines[target.line - 1].text.slice(column - 1, column - 1 + match.length) === match;
    const found = handle?.revealLineRange?.({
      startLine: target.line,
      endLine: last,
      ...(exact ? { column, length: match.length } : {}),
    });
    if (!found) {
      toast.info(t("novelStudio.locate.unsupported"));
    } else if (isNarrow()) {
      setReturnTo(note.id);
      onOpenChange(false);
    }
  }, [editor, note, onOpenChange, scan, scanNow, t]);

  const panel = useRef<HTMLElement>(null);
  // 窄屏下面板盖着编辑器，焦点要留在面板里，否则键盘会弹出来挡住它
  const keepFocus = useCallback(() => {
    if (isNarrow()) panel.current?.querySelector<HTMLElement>("[data-panel-close]")?.focus();
  }, []);

  const [written, setWritten] = useState<{ text: string; message: string } | null>(null);
  // 换了笔记或编辑器重建，原来的撤销记录就没有了
  useEffect(() => setWritten(null), [editor, note.id]);
  const finishWrite = useCallback((handle: NoteEditorHandle, message: string) => {
    handle.flushSave();
    setWritten({ text: textOf(scanNow().lines), message });
    keepFocus();
    return true;
  }, [keepFocus, scanNow]);
  const applyEdits = useCallback((edits: readonly EditorLineEdit[], message: string) => runWrite(() => {
    const handle = editor();
    if (!canWrite || !handle?.applyLineEdits) {
      toast.info(t("novelStudio.write.unsupported"));
      return false;
    }
    if (!handle.applyLineEdits(edits)) {
      scanNow();
      toast.warning(t("novelStudio.write.conflict"));
      return false;
    }
    return finishWrite(handle, message);
  }), [canWrite, editor, finishWrite, runWrite, scanNow, t]);
  const insertMarkdown = useCallback((markdown: string, where: "cursor" | "end", message: string) => runWrite(() => {
    const handle = editor();
    const done = canWrite && handle
      && (where === "cursor" ? handle.insertMarkdownAtCursor?.(markdown) : handle.appendMarkdown?.(markdown));
    if (!handle || !done) {
      toast.info(t("novelStudio.write.unsupported"));
      return false;
    }
    return finishWrite(handle, message);
  }), [canWrite, editor, finishWrite, runWrite, t]);

  // 写入之后正文又动过，编辑器的“撤销一步”就不再是撤回这次写入
  const undoable = useMemo(
    () => (written && scan && textOf(scan.lines) === written.text ? written : null),
    [scan, written],
  );
  const undoWrite = () => runWrite(() => {
    const handle = editor();
    const done = Boolean(undoable && textOf(readChapterLines(note, handle)) === undoable.text && handle?.undoLastEdit?.());
    if (done) {
      handle?.flushSave();
      toast.success(t("novelStudio.write.undone"));
    } else {
      toast.info(t("novelStudio.write.undoFailed"));
    }
    setWritten(null);
    scanNow();
    keepFocus();
    return done;
  });

  /* ---------------------------------------------------------------- 打开与关闭 */

  const opener = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (open) {
      opener.current = document.activeElement;
      setReturnTo(null);
      // 宽屏下不抢焦点，作者可以继续打字
      keepFocus();
    } else if (panel.current?.contains(document.activeElement) && opener.current instanceof HTMLElement && opener.current.isConnected) {
      opener.current.focus();
    }
  }, [keepFocus, open]);

  useEffect(() => {
    if (!open) return;
    return registerMobileBackHandler("sheet", () => {
      if (!isNarrow()) return false;
      onOpenChange(false);
      return true;
    });
  }, [onOpenChange, open]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    // 弹窗经传送门渲染，事件会冒泡到这里，但不归面板管
    if (!event.currentTarget.contains(event.target as Node) || event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
    } else if (event.key === "Tab" && isNarrow()) {
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter((element) => element.offsetParent !== null && element.tabIndex >= 0);
      const edge = event.shiftKey ? controls[0] : controls[controls.length - 1];
      if (document.activeElement !== edge) return;
      event.preventDefault();
      (event.shiftKey ? controls[controls.length - 1] : controls[0])?.focus();
    }
  };

  const value: NovelStudioValue = {
    note,
    canWrite,
    chapter,
    project,
    rules,
    saveRules,
    strictMode,
    setStrictMode,
    scan,
    scanning: pending,
    scanNow,
    locate,
    applyEdits,
    insertMarkdown,
    pack,
    setPack,
    packRequest,
    openTab: setTab,
    bibleSection,
    openBible,
    polishRequest,
    requestPolish,
  };

  const overdue = detail
    ? findOverdueForeshadowings(detail.foreshadowings, Math.max(titleChapter ?? 0, currentChapter ?? 0)).length
    : 0;
  const lint = scan?.analysis.lint;

  return (
    <NovelStudioContext.Provider value={value}>
      {!open && returnTo === note.id && (
        <div className="fixed bottom-[calc(env(safe-area-inset-bottom)+20px)] right-4 z-50 flex h-11 items-center rounded-full border border-app-border bg-app-elevated pl-4 text-tx-primary shadow-xl md:hidden">
          <button type="button" onClick={() => onOpenChange(true)} className="inline-flex h-full items-center gap-2 text-sm font-medium">
            <BookOpenText size={16} className="text-accent-primary" />
            {t("novelStudio.back")}
          </button>
          <button
            type="button"
            aria-label={t("novelStudio.close")}
            onClick={() => setReturnTo(null)}
            className="flex h-11 w-11 items-center justify-center text-tx-tertiary"
          >
            <X size={14} />
          </button>
        </div>
      )}
      <aside
        ref={panel}
        id="novel-studio-panel"
        hidden={!open}
        aria-label={t("novelStudio.title")}
        onKeyDown={onKeyDown}
        className={cn(
          "fixed inset-0 z-50 flex-col overflow-hidden bg-app-surface pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] text-tx-primary md:relative md:inset-auto md:z-auto md:w-[420px] md:max-w-[50%] md:shrink-0 md:border-l md:border-app-border",
          open && "flex",
        )}
      >
        <header className="flex shrink-0 items-center gap-2 px-4 pb-1 pt-3">
          <BookOpenText size={16} className="shrink-0 text-accent-primary" aria-hidden />
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{t("novelStudio.title")}</h2>
          <Button
            data-panel-close
            variant="ghost"
            size="icon"
            className="h-11 w-11 md:h-7 md:w-7"
            aria-label={t("novelStudio.close")}
            title={t("novelStudio.close")}
            onClick={close}
          >
            <X size={15} />
          </Button>
        </header>
        <ProjectBar overdue={overdue} />
        <Tabs
          className="mx-3 mb-2 shrink-0"
          label={t("novelStudio.title")}
          value={tab}
          onChange={setTab}
          items={[
            { value: "lint", label: t("novelStudio.tabs.lint"), count: lint?.issues.length, tone: lint && LEVEL_TONE[lint.level] },
            { value: "dialogue", label: t("novelStudio.tabs.dialogue"), count: scan?.analysis.dialogue.issues.length },
            { value: "bible", label: t("novelStudio.tabs.bible"), count: overdue, tone: LEVEL_TONE.yellow },
            { value: "writer", label: t("novelStudio.tabs.writer") },
          ]}
        />
        {tab === "lint" && <LintTab />}
        {tab === "dialogue" && <DialogueTab />}
        {/* 这两个页签有填到一半的内容和进行中的生成，切走时只隐藏 */}
        <BibleTab key={projectId || "none"} hidden={tab !== "bible"} />
        <WriterTab hidden={tab !== "writer"} />
        {undoable && (
          <div role="status" className="flex shrink-0 items-center gap-2 border-t border-app-border/70 bg-emerald-500/8 px-4 py-1.5 text-xs text-tx-secondary">
            <span className="min-w-0 flex-1 truncate">{undoable.message}</span>
            <MiniButton tone="primary" onClick={undoWrite}>
              <Undo2 size={12} />
              {t("novelStudio.write.undo")}
            </MiniButton>
          </div>
        )}
      </aside>
    </NovelStudioContext.Provider>
  );
}

export default memo(NovelStudioPanel);
