import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, Copy, ListTree, Loader2, Settings, Sparkles, Square, TextCursorInput } from "lucide-react";
import { useTranslation } from "react-i18next";
import CopilotMessageBody from "@/components/agent/CopilotMessageBody";
import AiGeneratedNotice from "@/components/aiCollaboration/AiGeneratedNotice";
import { Button } from "@/components/ui/button";
import { useAIConnectionAvailable } from "@/lib/aiConnection";
import { copyText } from "@/lib/clipboard";
import { countWords, NOVEL_ACTIONS, packContext, type LineRange, type NovelAction } from "@/lib/novelEngine";
import { buildRewrite, cleanModelText, splitRewriteRanges } from "@/lib/novelRewrite";
import { streamNovelAction, type NovelActionInput } from "@/lib/novelStudioApi";
import { toast } from "@/lib/toast";
import { useNovelStudio } from "./novelStudioContext";
import { DiffText, Field, inputClass, MiniButton, Tabs } from "./novelStudioUi";
import PolishReview, { type PolishResult } from "./PolishReview";
import PromptEditor from "./PromptEditor";
import StateDiffReview from "./StateDiffReview";
import { novelErrorMessage } from "./useNovelProject";
import { parseLimit } from "./wordList";

const DEFAULT_TARGET_WORDS = 3000;
/** 流式输出时界面的刷新间隔 */
const PAINT_INTERVAL_MS = 80;

type PerAction<T> = Partial<Record<NovelAction, T>>;

interface WriterState {
  action: NovelAction;
  beats: string;
  targetWords: string;
  continues: boolean;
  instructions: PerAction<string>;
  running: { action: NovelAction; step: number; steps: number; controller: AbortController } | null;
  texts: PerAction<string>;
  errors: PerAction<string>;
  polish: PolishResult | null;
}

const BLANK: WriterState = {
  action: "beat_sheet",
  beats: "",
  targetWords: String(DEFAULT_TARGET_WORDS),
  continues: true,
  instructions: {},
  running: null,
  texts: {},
  errors: {},
  polish: null,
};

/** 四个写作动作；每次请求只带设定与正文，没有历史对话 */
export default function WriterTab({ hidden }: { hidden: boolean }) {
  const { t } = useTranslation();
  const {
    note, project, scan, scanNow, strictMode, rules, canWrite, pack, setPack, packRequest,
    insertMarkdown, openBible, polishRequest, requestPolish,
  } = useNovelStudio();
  const { detail, projectId } = project;
  const aiAvailable = useAIConnectionAvailable();

  // 每章各存一份：中途去翻别的章节，生成照常进行，回来结果还在
  const [states, setStates] = useState<Record<string, WriterState | undefined>>({});
  const { action, beats, targetWords, continues, instructions, running, texts, errors, polish } = states[note.id] || BLANK;
  const update = (patch: Partial<WriterState> | ((state: WriterState) => Partial<WriterState>)) => {
    setStates((all) => {
      const state = all[note.id] || BLANK;
      return { ...all, [note.id]: { ...state, ...(typeof patch === "function" ? patch(state) : patch) } };
    });
  };

  const controllers = useRef(new Set<AbortController>());
  useEffect(() => {
    const active = controllers.current;
    return () => active.forEach((controller) => controller.abort());
  }, []);

  const hasProse = Boolean(scan && scan.lines.some((line) => line.kind === "prose"));
  const needsProse = action === "deai_polish" || action === "state_diff";
  const needsContext = action === "beat_sheet" || action === "draft";

  const start = async (next: NovelAction, range: LineRange | null = null) => {
    if (running) {
      toast.info(t("novelStudio.writer.busy"));
      return;
    }
    const { lines } = scanNow();
    const batches = next === "deai_polish" ? splitRewriteRanges(lines, range) : [null];
    if (batches.length === 0) {
      toast.info(t("novelStudio.writer.emptyChapter"));
      return;
    }
    const controller = new AbortController();
    controllers.current.add(controller);
    const instruction = (instructions[next] || "").trim();
    const request: NovelActionInput = {
      action: next,
      noteId: note.id,
      strictMode,
      ...(projectId ? { projectId } : { rules }),
      ...(instruction ? { instruction } : {}),
    };
    if (next === "beat_sheet" || next === "draft") request.context = packRequest;
    if (next === "draft") {
      request.beats = beats.trim() || undefined;
      request.targetWords = Math.min(20_000, Math.max(100, parseLimit(targetWords) ?? DEFAULT_TARGET_WORDS));
      if (continues && hasProse) Object.assign(request, { continueFromText: true, lines });
    }
    if (next === "state_diff") Object.assign(request, { lines, context: { chapterNumber: pack.chapterNumber } });
    if (next === "deai_polish") {
      request.lines = lines;
      update({ polish: { lines, hunks: [], incomplete: false } });
    }

    let text = "";
    const show = () => update((state) => ({ texts: { ...state.texts, [next]: text } }));
    const fail = (message: string) => update((state) => ({ errors: { ...state.errors, [next]: message } }));
    fail("");
    try {
      for (let index = 0; index < batches.length; index += 1) {
        const batch = batches[index];
        update({ running: { action: next, step: index + 1, steps: batches.length, controller } });
        text = "";
        show();
        let painted = 0;
        text = await streamNovelAction({ ...request, ...(batch ? { range: batch } : {}) }, {
          signal: controller.signal,
          onText: (delta) => {
            text += delta;
            const now = Date.now();
            if (now - painted < PAINT_INTERVAL_MS) return;
            painted = now;
            show();
          },
        });
        if (batch) {
          const { hunks, incomplete } = buildRewrite(lines, batch, text);
          update((state) => ({
            polish: state.polish && {
              lines,
              hunks: state.polish.hunks.concat(hunks),
              incomplete: state.polish.incomplete || incomplete,
            },
          }));
          text = "";
        }
      }
    } catch (error) {
      // 主动停止不算出错，已经写出来的部分照样能用
      if (!controller.signal.aborted) fail(novelErrorMessage(t, error));
    }
    controllers.current.delete(controller);
    if (next === "deai_polish") text = "";
    show();
    update({ running: null });
  };

  // 质检列表里点了“AI 改写”：切过来直接处理那几行
  const latest = useRef({ start, update });
  latest.current = { start, update };
  useEffect(() => {
    if (!polishRequest || polishRequest.noteId !== note.id) return;
    requestPolish(null);
    latest.current.update({ action: "deai_polish" });
    if (aiAvailable) void latest.current.start("deai_polish", polishRequest.range);
  }, [aiAvailable, note.id, polishRequest, requestPolish]);

  // 生成时跟着往下滚；用户自己往上翻就不再拽回来
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const text = texts[action] || "";
  const isRunning = running !== null && running.action === action;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && isRunning && follow.current) element.scrollTop = element.scrollHeight;
  }, [isRunning, text]);

  const context = useMemo(() => (detail ? packContext(detail, packRequest) : null), [detail, packRequest]);
  const copy = async (value: string) => {
    if (await copyText(value)) toast.success(t("novelStudio.copied"));
    else toast.error(t("novelStudio.copyFailed"));
  };
  const clean = () => cleanModelText(text);
  const insert = (where: "cursor" | "end") => {
    insertMarkdown(clean(), where, t("novelStudio.writer.inserted", { count: countWords(clean()) }));
  };
  const lint = scan ? scan.analysis.lint : null;

  const ready = aiAvailable && !running
    && (!needsProse || hasProse)
    && (action !== "deai_polish" || canWrite)
    && (action !== "state_diff" || detail !== null)
    && (!needsContext || detail !== null || Boolean(pack.intent.trim() || beats.trim() || (instructions[action] || "").trim()));

  return (
    <div
      ref={scroller}
      role="tabpanel"
      aria-label={t("novelStudio.tabs.writer")}
      hidden={hidden}
      onScroll={(event) => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
        follow.current = scrollHeight - scrollTop - clientHeight < 48;
      }}
      className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-3 pb-4"
    >
      {!aiAvailable && (
        <div className="space-y-2.5 rounded-2xl bg-app-hover/60 p-3.5">
          <p className="text-[13px] font-medium text-tx-primary">{t("novelStudio.writer.noAiTitle")}</p>
          <p className="text-xs leading-5 text-tx-secondary">{t("novelStudio.writer.noAiHint")}</p>
          <div className="flex flex-wrap gap-1.5">
            <MiniButton
              tone="primary"
              onClick={() => window.dispatchEvent(new CustomEvent("nowen:open-settings", { detail: { tab: "ai" } }))}
            >
              <Settings size={12} />
              {t("novelStudio.writer.openSettings")}
            </MiniButton>
            {context && (
              <MiniButton className="bg-app-surface" onClick={() => void copy(context.markdown)}>
                <Copy size={12} />
                {t("novelStudio.writer.copyContext")}
              </MiniButton>
            )}
          </div>
        </div>
      )}
      <Tabs<NovelAction>
        label={t("novelStudio.tabs.writer")}
        className="bg-transparent p-0"
        value={action}
        onChange={(value) => update({ action: value })}
        items={NOVEL_ACTIONS.map((value) => ({ value, label: t(`novelStudio.writer.actions.${value}`) }))}
      />
      <p className="px-1 text-xs leading-5 text-tx-tertiary">{t(`novelStudio.writer.hints.${action}`)}</p>

      {action === "beat_sheet" && (
        <Field label={t("novelStudio.context.intent")}>
          <textarea
            className={inputClass}
            rows={3}
            maxLength={4000}
            value={pack.intent}
            placeholder={t("novelStudio.context.intentPlaceholder")}
            onChange={(event) => setPack({ intent: event.target.value })}
          />
        </Field>
      )}
      {action === "draft" && (
        <>
          <Field label={t("novelStudio.writer.beats")}>
            <textarea
              className={inputClass}
              rows={5}
              maxLength={20_000}
              value={beats}
              placeholder={t("novelStudio.writer.beatsPlaceholder")}
              onChange={(event) => update({ beats: event.target.value })}
            />
          </Field>
          <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
            <Field label={t("novelStudio.writer.targetWords")} className="w-32">
              <input
                type="number"
                inputMode="numeric"
                min={100}
                max={20000}
                step={100}
                className={inputClass}
                value={targetWords}
                onChange={(event) => update({ targetWords: event.target.value })}
              />
            </Field>
            {hasProse && (
              <label className="flex min-h-9 cursor-pointer items-center gap-2 text-xs text-tx-secondary">
                <input
                  type="checkbox"
                  checked={continues}
                  onChange={(event) => update({ continues: event.target.checked })}
                  className="h-3.5 w-3.5 accent-[var(--color-accent-primary)] max-md:h-5 max-md:w-5"
                />
                {t("novelStudio.writer.continueText")}
              </label>
            )}
          </div>
        </>
      )}
      {needsContext && (
        <div className="flex items-center gap-2 px-1 text-xs leading-5 text-tx-tertiary">
          <span className="min-w-0 flex-1">
            {context
              ? t("novelStudio.writer.contextSummary", {
                characters: context.json.characters.length,
                foreshadowings: context.json.foreshadowings.length,
                anchors: context.json.styleAnchors.length,
                tokens: context.tokenEstimate,
              })
              : t("novelStudio.writer.contextNone")}
          </span>
          {context && <MiniButton onClick={() => openBible("context")}>{t("novelStudio.writer.adjust")}</MiniButton>}
        </div>
      )}
      {action === "deai_polish" && lint && (
        <p className="px-1 text-xs leading-5 text-tx-secondary">
          {t("novelStudio.writer.polishSummary", { score: lint.score, count: lint.issues.length + (scan?.analysis.dialogue.issues.length || 0) })}
        </p>
      )}
      {action === "state_diff" && (detail ? (
        <Field label={t("novelStudio.context.chapter")} className="w-32">
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={100000}
            className={inputClass}
            value={pack.chapterNumber ?? ""}
            onChange={(event) => setPack({ chapterNumber: parseLimit(event.target.value) })}
          />
        </Field>
      ) : (
        <p className="px-1 text-xs leading-5 text-amber-700 dark:text-amber-300">{t("novelStudio.writer.stateNeedsProject")}</p>
      ))}
      <Field label={t("novelStudio.writer.instruction")}>
        <input
          className={inputClass}
          maxLength={2000}
          value={instructions[action] || ""}
          placeholder={t("novelStudio.writer.instructionPlaceholder")}
          onChange={(event) => update({ instructions: { ...instructions, [action]: event.target.value } })}
        />
      </Field>

      {isRunning ? (
        <Button variant="outline" size="sm" className="w-full max-md:h-11" onClick={() => running.controller.abort()}>
          <Square size={12} className="mr-1.5 fill-current" />
          {t("novelStudio.writer.stop")}
          {running.steps > 1 && <span className="ml-1.5 tabular-nums text-tx-tertiary">{running.step}/{running.steps}</span>}
        </Button>
      ) : (
        <Button
          size="sm"
          className="w-full max-md:h-11"
          disabled={!ready}
          onClick={() => {
            follow.current = true;
            void start(action);
          }}
        >
          <Sparkles size={13} className="mr-1.5" />
          {t(`novelStudio.writer.run.${action}`)}
        </Button>
      )}

      {errors[action] && (
        <p role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-xs leading-5 text-red-700 dark:text-red-300">{errors[action]}</p>
      )}
      {isRunning && !text && (
        <p role="status" className="flex items-center gap-2 px-1 text-xs text-tx-tertiary">
          <Loader2 size={13} className="animate-spin" />
          {t("novelStudio.writer.waiting")}
        </p>
      )}

      {(text || (action === "deai_polish" && polish && polish.hunks.length > 0)) && <AiGeneratedNotice />}
      {action === "beat_sheet" && text && (
        <section aria-label={t("novelStudio.writer.actions.beat_sheet")} className="space-y-2">
          <div className="rounded-2xl bg-app-hover/45 p-3 text-[13px] leading-6">
            <CopilotMessageBody content={text} />
          </div>
          {!isRunning && (
            <div className="flex flex-wrap gap-1.5">
              <MiniButton tone="primary" className="flex-1" onClick={() => update({ beats: clean(), action: "draft" })}>
                <ListTree size={12} />
                {t("novelStudio.writer.useBeats")}
              </MiniButton>
              {canWrite && (
                <MiniButton className="bg-app-hover/70" onClick={() => insert("cursor")}>
                  <TextCursorInput size={12} />
                  {t("novelStudio.writer.insertCursor")}
                </MiniButton>
              )}
              <MiniButton className="bg-app-hover/70" onClick={() => void copy(clean())}>
                <Copy size={12} />
                {t("novelStudio.copy")}
              </MiniButton>
            </div>
          )}
        </section>
      )}
      {action === "draft" && text && (
        <section aria-label={t("novelStudio.writer.actions.draft")} className="space-y-2">
          <div className="rounded-2xl bg-app-hover/45 p-3">
            <DiffText segments={[{ type: "add", text: isRunning ? text : clean() }]} />
          </div>
          {!isRunning && (
            <>
              <p className="px-1 text-xs text-tx-tertiary">{t("novelStudio.writer.draftWords", { count: countWords(clean()) })}</p>
              <div className="flex flex-wrap gap-1.5">
                <MiniButton tone="primary" className="flex-1" disabled={!canWrite} onClick={() => insert("end")}>
                  <ArrowDownToLine size={12} />
                  {t("novelStudio.writer.insertEnd")}
                </MiniButton>
                <MiniButton className="bg-app-hover/70" disabled={!canWrite} onClick={() => insert("cursor")}>
                  <TextCursorInput size={12} />
                  {t("novelStudio.writer.insertCursor")}
                </MiniButton>
                <MiniButton className="bg-app-hover/70" onClick={() => void copy(clean())}>
                  <Copy size={12} />
                  {t("novelStudio.copy")}
                </MiniButton>
              </div>
            </>
          )}
        </section>
      )}
      {action === "deai_polish" && polish && (
        <PolishReview key={note.id} result={polish} busy={isRunning} onApplied={() => update({ polish: null })} />
      )}
      {isRunning && text && (action === "deai_polish" || action === "state_diff") && (
        <p role="status" className="line-clamp-4 whitespace-pre-wrap break-words rounded-xl bg-app-hover/45 px-3 py-2 text-xs leading-5 text-tx-tertiary">
          {text.slice(-160)}
        </p>
      )}
      {action === "state_diff" && text && !isRunning && !errors.state_diff && (
        <StateDiffReview key={text} output={text} onApplied={() => update((state) => ({ texts: { ...state.texts, state_diff: "" } }))} />
      )}

      <PromptEditor action={action} />
    </div>
  );
}
