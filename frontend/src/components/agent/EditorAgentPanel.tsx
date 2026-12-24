import { readAiProvenance } from "@/lib/aiContentProvenance";
import AiGeneratedNotice from "@/components/aiCollaboration/AiGeneratedNotice";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { sameAgentSnapshot, type AgentRun } from "@/lib/agentEdits";
import type { NoteEditorHandle } from "@/components/editors/types";
import type { Note } from "@/types";
import { Button } from "@/components/ui/button";
import {
  ArrowDownToLine,
  ArrowUpToLine,
  AtSign,
  Check,
  CheckSquare,
  Copy,
  CornerDownLeft,
  FilePlus2,
  FileText,
  GitCompare,
  LocateFixed,
  Loader2,
  RefreshCw,
  Replace,
  Scissors,
  Send,
  Sparkles,
  Square,
  Tag,
  Trash2,
  Undo2,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import ChatSkillsPicker from "../aiCollaboration/ChatSkillsPicker";
import CopilotMessageBody from "./CopilotMessageBody";
import { collaborationScope } from "@/lib/aiCollaboration";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/lib/toast";
import {
  clearCopilotHistory,
  deriveTitleFromMarkdown,
  extractTodosFromMarkdown,
  FOLLOW_UP_REFINEMENTS,
  loadAutoApplyPref,
  loadCopilotHistory,
  parseTitleAndTagsSuggestion,
  QUICK_ACTIONS_BY_CONTEXT,
  saveAutoApplyPref,
  saveCopilotHistory,
  streamEditorCopilot,
  unwrapAssistantContentForInsert,
  type CopilotMessage,
  type EditorCopilotAction,
  type EditorCopilotScope,
  type ExternalCopilotRequest,
} from "@/lib/editorCopilot";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

const LONG_DOCUMENT_THRESHOLD = 18_000;

interface EditorContextState {
  kind: "empty" | "selection" | "note";
  selection: string;
  section: { heading: string; text: string } | null;
  docLength: number;
}

interface ReferenceNote {
  id: string;
  title: string;
}

export interface EditorAgentPanelProps {
  note: Note;
  editor: () => NoteEditorHandle | null;
  onClose: () => void;
  onApplyTitle?: (title: string) => Promise<boolean> | boolean;
  onApplyTags?: (tags: string[]) => Promise<boolean> | boolean;
  onSaveAsNote?: (title: string, markdown: string) => Promise<boolean> | boolean;
  pendingRequest?: ExternalCopilotRequest | null;
  onConsumePendingRequest?: () => void;
}

const AUTO_APPLY_EXCLUDED_ACTIONS = new Set<EditorCopilotAction>([
  "explain",
  "title_tags",
  "excel_analyze",
  "excel_formula",
]);

export default function EditorAgentPanel({
  note,
  editor,
  onClose,
  onApplyTitle,
  onApplyTags,
  onSaveAsNote,
  pendingRequest,
  onConsumePendingRequest,
}: EditorAgentPanelProps) {
  const { t } = useTranslation();
  const [instruction, setInstruction] = useState("");
  const [run, setRun] = useState<AgentRun | null>(null);
  const [selectedEditIndices, setSelectedEditIndices] = useState<Set<number>>(() => new Set());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [skillScope, setSkillScope] = useState(collaborationScope);
  const selectedSkill = useRef<{ id: string; scope: string } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const streamAbortRef = useRef<AbortController | null>(null);

  // 多轮对话记录（按账号空间 + noteId 隔离持久化；加密笔记不存）
  const historyKey = `${skillScope}:${note.id}`;
  const loadedHistoryKeyRef = useRef(historyKey);
  const [messages, setMessages] = useState<CopilotMessage[]>(() =>
    note.contentFormat?.startsWith("encrypted-note-") ? [] : loadCopilotHistory(collaborationScope(), note.id),
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [manualScope, setManualScope] = useState<EditorCopilotScope | null>(null);
  const [autoApply, setAutoApply] = useState<boolean>(() => loadAutoApplyPref());
  const [diffOpenIds, setDiffOpenIds] = useState<Set<string>>(() => new Set());
  const [syncingTodosId, setSyncingTodosId] = useState<string | null>(null);
  const [savingNoteId, setSavingNoteId] = useState<string | null>(null);
  const consumedRequestIdRef = useRef<number | null>(null);

  // @引用其他笔记作为参考上下文
  const [refPickerOpen, setRefPickerOpen] = useState(false);
  const [refQuery, setRefQuery] = useState("");
  const [refCandidates, setRefCandidates] = useState<ReferenceNote[]>([]);
  const [refLoading, setRefLoading] = useState(false);
  const [references, setReferences] = useState<ReferenceNote[]>([]);

  const readContext = useCallback((): EditorContextState => {
    const handle = editor();
    const snapshot = handle?.getSnapshot?.();
    const selection = handle?.getAgentSelection?.().trim() || "";
    const section = handle?.getCurrentSection?.() ?? null;
    const plainText = snapshot?.contentText ?? snapshot?.content ?? note.contentText ?? "";
    let empty = snapshot?.content === "" && plainText.trim() === "";
    if (snapshot && note.contentFormat === "tiptap-json") {
      try {
        const doc = JSON.parse(snapshot.content);
        empty = doc.type === "doc"
          && doc.content?.length === 1
          && doc.content[0].type === "paragraph"
          && !doc.content[0].content?.length;
      } catch {
        empty = false;
      }
    }
    return {
      kind: selection ? "selection" : empty ? "empty" : "note",
      selection,
      section,
      docLength: plainText.length,
    };
  }, [editor, note.contentFormat, note.contentText]);

  const [context, setContext] = useState<EditorContextState>(readContext);

  // 自动感知左侧编辑器选区与光标所在章节，做到“划选即同步”
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (!alive.current) return;
        const next = readContext();
        setContext((prev) => {
          if (
            prev.kind === next.kind
            && prev.selection === next.selection
            && prev.docLength === next.docLength
            && prev.section?.heading === next.section?.heading
          ) {
            return prev;
          }
          // 划出新选区时自动取消手动锁定，立即聚焦到选中文本
          if (next.selection && next.selection !== prev.selection) {
            setManualScope(null);
          }
          return next;
        });
      }, 180);
    };
    document.addEventListener("selectionchange", refresh);
    window.addEventListener("mouseup", refresh);
    window.addEventListener("keyup", refresh);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("selectionchange", refresh);
      window.removeEventListener("mouseup", refresh);
      window.removeEventListener("keyup", refresh);
    };
  }, [readContext]);

  const effectiveScope: EditorCopilotScope = useMemo(() => {
    if (manualScope) {
      if (manualScope === "selection" && !context.selection) return context.section ? "section" : "note";
      if (manualScope === "section" && !context.section) return "note";
      return manualScope;
    }
    if (context.selection) return "selection";
    if (context.kind === "empty") return "empty";
    if (context.docLength > LONG_DOCUMENT_THRESHOLD && context.section) return "section";
    return "note";
  }, [manualScope, context]);

  const docKind: "ppt" | "excel" | "mindmap" | "normal" =
    note.noteType === "ppt" || note.contentFormat === "ppt-json"
      ? "ppt"
      : note.noteType === "excel" || note.contentFormat === "excel"
        ? "excel"
        : note.noteType === "mindmap" || note.contentFormat === "mindmap"
          ? "mindmap"
          : "normal";

  const supportsProposal = ["markdown", "tiptap-json"].includes(note.contentFormat || "")
    && docKind === "normal";
  const shortcuts = context.kind === "empty"
    ? ["draft", "outline"]
    : context.kind === "selection"
      ? ["polish", "shorten"]
      : ["polish", "summarize", "structure"];

  const copilotActions = useMemo(() => {
    if (docKind === "ppt") return QUICK_ACTIONS_BY_CONTEXT.ppt;
    if (docKind === "excel") return QUICK_ACTIONS_BY_CONTEXT.excel;
    if (docKind === "mindmap") return QUICK_ACTIONS_BY_CONTEXT.mindmap;
    return QUICK_ACTIONS_BY_CONTEXT[effectiveScope] || QUICK_ACTIONS_BY_CONTEXT.note;
  }, [docKind, effectiveScope]);

  const alive = useRef(true);
  const lock = useRef(false);
  const runId = useRef<string | null>(null);
  const cancelled = useRef(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const steps = (run?.steps || []).filter((step, index, all) =>
    step.toolName !== "run" && !all.slice(index + 1).some((next) => next.toolName === step.toolName),
  );
  const canStart = !run || ["completed", "failed", "cancelled", "interrupted"].includes(run.status);

  // 新提案到达时默认全选所有 edit
  useEffect(() => {
    if (run?.proposal?.edits) {
      setSelectedEditIndices(new Set(run.proposal.edits.map((_, idx) => idx)));
    } else {
      setSelectedEditIndices(new Set());
    }
  }, [run?.id, run?.proposal?.token, run?.proposal?.edits?.length]);

  // 切换笔记或账号空间时隔离重载对话历史，防止跨笔记串写
  useEffect(() => {
    if (loadedHistoryKeyRef.current === historyKey) return;
    loadedHistoryKeyRef.current = historyKey;
    streamAbortRef.current?.abort();
    setStreaming(false);
    setError("");
    setReferences([]);
    setManualScope(null);
    setMessages(note.contentFormat?.startsWith("encrypted-note-") ? [] : loadCopilotHistory(skillScope, note.id));
  }, [historyKey, skillScope, note.id, note.contentFormat]);

  // 持久化当前笔记对话历史
  useEffect(() => {
    if (loadedHistoryKeyRef.current !== historyKey) return;
    if (!streaming && !note.contentFormat?.startsWith("encrypted-note-")) {
      saveCopilotHistory(skillScope, note.id, messages);
    }
  }, [messages, streaming, skillScope, note.id, note.contentFormat, historyKey]);

  // 自动滚到底部
  useEffect(() => {
    if (messages.length > 0 && typeof scrollEndRef.current?.scrollIntoView === "function") {
      scrollEndRef.current.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [messages.length, streaming]);

  const errorText = useCallback((value: unknown) => {
    const code = (value as { code?: string; message?: string }).code || (value as Error).message || "AGENT_REQUEST_FAILED";
    if (code === "SKILL_UNAVAILABLE") return t("aiCollaboration.skillUnavailable");
    if (code === "SCOPE_CHANGED") return t("aiCollaboration.chatScopeChanged");
    const rawMsg = (value as Error)?.message;
    const fallback = rawMsg && rawMsg !== code && !/^[A-Z0-9_]+$/.test(rawMsg)
      ? rawMsg
      : t("agent.errors.AGENT_REQUEST_FAILED");
    return t(`agent.errors.${code}`, { defaultValue: fallback });
  }, [t]);

  useEffect(() => {
    const changed = () => {
      const scope = collaborationScope();
      if (selectedSkill.current?.scope !== scope) selectedSkill.current = null;
      setSkillScope(scope);
      setReferences([]);
      setMessages(note.contentFormat?.startsWith("encrypted-note-") ? [] : loadCopilotHistory(scope, note.id));
    };
    const events = ["nowen:workspace-changed", "nowen:token-changed", "nowen:server-url-changed", "storage"];
    events.forEach((event) => window.addEventListener(event, changed));
    return () => events.forEach((event) => window.removeEventListener(event, changed));
  }, [note.id, note.contentFormat]);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);

  useEffect(() => {
    alive.current = true;
    cancelled.current = false;
    void api.agent.capabilities().then(async (capabilities) => {
      if (capabilities.enabled && capabilities.aiContentLabels !== "v1") throw new Error("AI_LABELING_UNSUPPORTED");
      const latest = capabilities.enabled && supportsProposal
        ? await api.agent.latest(note.id).catch(() => null)
        : null;
      if (alive.current) {
        setEnabled(capabilities.enabled);
        setLoaded(true);
        setRun(latest);
        runId.current = latest?.id || null;
      }
    }).catch((e) => {
      if (alive.current) {
        setLoaded(true);
        setError(errorText(e));
      }
    });
    return () => {
      alive.current = false;
      cancelled.current = true;
      streamAbortRef.current?.abort();
      if (pollTimer.current) clearTimeout(pollTimer.current);
      if (runId.current) void api.agent.action(runId.current, "cancel").catch(() => undefined);
    };
  }, [errorText, note.id, supportsProposal]);

  useEffect(() => {
    if (!run || !["queued", "running"].includes(run.status)) return;
    const timer = setTimeout(() => {
      void api.agent.get(run.id).then((next) => {
        if (alive.current && !cancelled.current && runId.current === run.id) setRun(next);
      }).catch((e) => { if (alive.current) setError(errorText(e)); });
    }, 700);
    return () => clearTimeout(timer);
  }, [run, errorText]);

  // 搜索 @ 引用笔记候选
  useEffect(() => {
    if (!refPickerOpen) return;
    let active = true;
    setRefLoading(true);
    const timer = setTimeout(() => {
      void api.getNotes({
        workspaceId: note.workspaceId || "personal",
        ...(refQuery.trim() ? { search: refQuery.trim() } : {}),
        limit: "12",
      })
        .then((items) => {
          if (!active) return;
          const filtered = (Array.isArray(items) ? items : [])
            .filter((item) => item.id !== note.id && !item.contentFormat?.startsWith("encrypted-note-") && !item.isTrashed)
            .slice(0, 8)
            .map((item) => ({ id: item.id, title: item.title || t("editor.untitled") }));
          setRefCandidates(filtered);
        })
        .catch(() => { if (active) setRefCandidates([]); })
        .finally(() => { if (active) setRefLoading(false); });
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [refPickerOpen, refQuery, note.id, note.workspaceId, t]);

  /** 发起多轮流式对话 / 一键傻瓜操作 */
  async function sendCopilot(options?: {
    quickAction?: EditorCopilotAction;
    displayPrompt?: string;
    baseHistory?: CopilotMessage[];
  }) {
    if (lock.current || streaming || !enabled) return;
    const promptText = (options?.displayPrompt ?? instruction).trim();
    if (!promptText && !options?.quickAction) return;

    const currentScope = collaborationScope();
    const skill = selectedSkill.current;
    if (currentScope !== skillScope || (skill && skill.scope !== currentScope)) {
      setError(errorText(new Error("SCOPE_CHANGED")));
      return;
    }

    const latestCtx = readContext();
    setContext(latestCtx);
    const activeScope: EditorCopilotScope = manualScope
      ? (manualScope === "selection" && !latestCtx.selection ? "note" : manualScope)
      : latestCtx.selection
        ? "selection"
        : latestCtx.kind === "empty"
          ? "empty"
          : latestCtx.docLength > LONG_DOCUMENT_THRESHOLD && latestCtx.section
            ? "section"
            : "note";

    const snapshot = editor()?.getSnapshot?.();
    const fullText = snapshot?.contentText || snapshot?.content || note.contentText || "";
    const documentExcerpt = activeScope === "selection" || activeScope === "section"
      ? fullText.slice(0, 4_000)
      : fullText.slice(0, 14_000);

    const userMsg: CopilotMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: promptText || options?.quickAction || "",
      quickAction: options?.quickAction,
      createdAt: Date.now(),
    };
    const assistantId = `a-${Date.now() + 1}`;
    const assistantPlaceholder: CopilotMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      quickAction: options?.quickAction,
      ...(activeScope === "selection" && latestCtx.selection ? { sourceSelection: latestCtx.selection } : {}),
      createdAt: Date.now() + 1,
    };

    const seedHistory = options?.baseHistory ?? messages;
    const nextHistory = [...seedHistory, userMsg];
    setMessages([...nextHistory, assistantPlaceholder]);
    if (!options?.quickAction && !options?.displayPrompt) setInstruction("");
    setError("");
    setStreaming(true);

    const controller = new AbortController();
    streamAbortRef.current = controller;

    let finalContent = "";
    try {
      finalContent = await streamEditorCopilot(
        {
          ...(docKind !== "mindmap" && note.id ? { noteId: note.id } : {}),
          noteTitle: snapshot?.title || note.title,
          noteType: docKind,
          contentFormat: note.contentFormat,
          scope: activeScope,
          ...(latestCtx.selection ? { selectedText: latestCtx.selection.slice(0, 12_000) } : {}),
          ...(latestCtx.section ? { sectionHeading: latestCtx.section.heading, sectionText: latestCtx.section.text.slice(0, 12_000) } : {}),
          ...(documentExcerpt ? { documentExcerpt } : {}),
          ...(options?.quickAction ? { quickAction: options.quickAction } : {}),
          ...(skill ? { skillId: skill.id } : {}),
          ...(references.length > 0 ? { referenceNoteIds: references.map((r) => r.id) } : {}),
          messages: nextHistory.slice(-12).map((m) => ({ role: m.role, content: m.content })),
        },
        {
          signal: controller.signal,
          onChunk: (delta) => {
            if (!alive.current) return;
            setMessages((prev) =>
              prev.map((item) => (item.id === assistantId ? { ...item, content: item.content + delta } : item)),
            );
          },
        },
      );

      // 极速「自动写入」模式：生成完毕后自动写入对应位置，并附带一键撤回
      const shouldAutoApply = autoApply
        && Boolean(options?.quickAction)
        && !AUTO_APPLY_EXCLUDED_ACTIONS.has(options!.quickAction!)
        && finalContent.trim().length > 0
        && alive.current
        && !controller.signal.aborted;
      if (shouldAutoApply) {
        const autoMode: "replace" | "cursor" | "prepend" | "append" =
          docKind === "excel" || docKind === "ppt"
            ? "append"
            : docKind === "mindmap"
              ? "cursor"
              : activeScope === "selection"
                ? "replace"
                : options?.quickAction === "summarize"
                  ? "prepend"
                  : "cursor";
        applyMessageToEditor({ ...assistantPlaceholder, content: finalContent }, autoMode, { isAuto: true });
      }
    } catch (e) {
      if ((e as { name?: string } | null)?.name === "AbortError") return;
      if (alive.current) {
        setError(errorText(e));
        setMessages((prev) => prev.filter((item) => !(item.id === assistantId && !item.content.trim())));
      }
    } finally {
      if (streamAbortRef.current === controller) streamAbortRef.current = null;
      if (alive.current) setStreaming(false);
    }
  }

  /** 消费来自编辑器划词快捷条或 Cmd/Ctrl+J 的外部请求 */
  useEffect(() => {
    if (!pendingRequest || !loaded) return;
    if (consumedRequestIdRef.current === pendingRequest.id) return;
    consumedRequestIdRef.current = pendingRequest.id;
    onConsumePendingRequest?.();
    if (pendingRequest.focusInput) {
      setTimeout(() => inputRef.current?.focus(), 20);
    }
    if (!enabled) return;
    if (pendingRequest.quickAction) {
      const allDefs = Object.values(QUICK_ACTIONS_BY_CONTEXT).flat();
      const matched = allDefs.find((d) => d.id === pendingRequest.quickAction);
      void sendCopilot({
        quickAction: pendingRequest.quickAction,
        displayPrompt: pendingRequest.prompt || matched?.promptLabel || pendingRequest.quickAction,
      });
    } else if (pendingRequest.prompt?.trim()) {
      void sendCopilot({ displayPrompt: pendingRequest.prompt.trim() });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRequest, loaded, enabled]);

  /** 将 AI 回复直接写入编辑器（替换选中 / 选区下方插入 / 光标处插入 / 文首 / 文末），支持一键撤回 */
  function applyMessageToEditor(
    msg: CopilotMessage,
    mode: "replace" | "after" | "cursor" | "prepend" | "append",
    opts?: { isAuto?: boolean },
  ) {
    const handle = editor();
    if (!handle) {
      toast.error(t("agent.editorUi.editorNotReady"));
      return;
    }
    const clean = unwrapAssistantContentForInsert(msg.content);
    if (!clean) return;

    let ok = false;
    let label = "";
    if (mode === "replace") {
      ok = handle.replaceSelectionWithMarkdown?.(clean) ?? handle.insertMarkdownAtCursor?.(clean) ?? false;
      label = docKind === "ppt" ? t("agent.editorUi.actionReplaceSlides") : docKind === "excel" ? t("agent.editorUi.actionReplaceSheet") : t("agent.editorUi.actionReplaceSelection");
    } else if (mode === "after") {
      ok = handle.insertMarkdownAfterSelection?.(clean) ?? handle.appendMarkdown?.(clean) ?? false;
      label = t("agent.editorUi.actionInsertAfter");
    } else if (mode === "prepend") {
      ok = handle.prependMarkdown?.(clean) ?? handle.insertMarkdownAtCursor?.(clean) ?? false;
      label = t("agent.editorUi.actionPrepend");
    } else if (mode === "append") {
      ok = handle.appendMarkdown?.(clean) ?? false;
      label = docKind === "ppt" ? t("agent.editorUi.actionAppendSlides") : docKind === "excel" ? t("agent.editorUi.actionAppendSheet") : docKind === "mindmap" ? t("agent.editorUi.actionAppendRoot") : t("agent.editorUi.actionAppendEnd");
    } else {
      ok = handle.insertMarkdownAtCursor?.(clean) ?? handle.appendMarkdown?.(clean) ?? false;
      label = docKind === "ppt" ? t("agent.editorUi.actionInsertSlides") : docKind === "excel" ? t("agent.editorUi.actionNewSheet") : docKind === "mindmap" ? t("agent.editorUi.actionExpandBranch") : t("agent.editorUi.actionCursor");
    }
    label = opts?.isAuto ? t("agent.editorUi.autoApplyComplete", { action: label }) : t("agent.editorUi.applyComplete", { action: label });

    if (ok) {
      handle.flushSave();
      setMessages((prev) =>
        prev.map((item) => (item.id === msg.id ? { ...item, appliedLabel: label, canUndo: Boolean(handle.undoLastEdit) } : { ...item, canUndo: false })),
      );
      toast.success(label);
    } else if (!opts?.isAuto) {
      toast.error(
        docKind === "excel"
          ? t("agent.editorUi.noTable")
          : docKind === "mindmap"
            ? t("agent.editorUi.noBranch")
            : t("agent.editorUi.directUnsupported"),
      );
    }
  }

  /** 重新生成某条 AI 回复 */
  function handleRegenerate(assistantIdx: number) {
    if (streaming || busy || !enabled) return;
    let userIdx = assistantIdx - 1;
    while (userIdx >= 0 && messages[userIdx].role !== "user") userIdx--;
    if (userIdx < 0) return;
    const prevUser = messages[userIdx];
    const baseHistory = messages.slice(0, userIdx);
    void sendCopilot({
      quickAction: prevUser.quickAction,
      displayPrompt: prevUser.content,
      baseHistory,
    });
  }

  /** 将 AI 回复中的待办列表批量同步到 Nowen 任务中心 */
  async function handleSyncTodos(msg: CopilotMessage, todos: string[]) {
    if (!todos.length || syncingTodosId) return;
    setSyncingTodosId(msg.id);
    let createdCount = 0;
    try {
      for (const title of todos) {
        await api.createTask({
          title,
          ...(docKind !== "mindmap" && note.id ? { noteId: note.id } : {}),
        });
        createdCount++;
      }
      if (alive.current) {
        setMessages((prev) =>
          prev.map((item) => (item.id === msg.id ? { ...item, syncedTodoCount: createdCount } : item)),
        );
      }
      toast.success(t("agent.editorUi.todosSyncedToast", { n: createdCount }));
    } catch (e) {
      const message = (e as { message?: string } | null)?.message;
      toast.error(createdCount > 0 ? t("agent.editorUi.todosPartialError", { n: createdCount, error: message || t("agent.editorUi.unknownError") }) : message || t("agent.editorUi.syncFailed"));
    } finally {
      if (alive.current) setSyncingTodosId(null);
    }
  }

  /** 将 AI 回复一键另存为新笔记 */
  async function handleSaveMessageAsNote(msg: CopilotMessage) {
    if (!onSaveAsNote || savingNoteId) return;
    const clean = unwrapAssistantContentForInsert(msg.content);
    if (!clean) return;
    const title = deriveTitleFromMarkdown(clean, `${note.title || "笔记"} - AI 产出`);
    setSavingNoteId(msg.id);
    try {
      const ok = await onSaveAsNote(title, clean);
      if (ok && alive.current) {
        setMessages((prev) =>
          prev.map((item) => (item.id === msg.id ? { ...item, savedNoteTitle: title } : item)),
        );
      }
    } finally {
      if (alive.current) setSavingNoteId(null);
    }
  }

  function handleUndoApplied(msgId: string) {
    const handle = editor();
    if (handle?.undoLastEdit?.()) {
      handle.flushSave();
      setMessages((prev) =>
        prev.map((item) => (item.id === msgId ? { ...item, appliedLabel: t("agent.editorUi.undone"), canUndo: false } : item)),
      );
      toast.success(t("agent.editorUi.undoToast"));
    } else {
      toast.error(t("agent.editorUi.undoFailed"));
    }
  }

  async function handleApplyTitleAndTags(msg: CopilotMessage) {
    const suggestion = parseTitleAndTagsSuggestion(msg.content);
    if (!suggestion) return;
    const appliedParts: string[] = [];
    if (suggestion.title && onApplyTitle) {
      const ok = await onApplyTitle(suggestion.title);
      if (ok) appliedParts.push(t("agent.editorUi.titlePart"));
    }
    if (suggestion.tags.length > 0 && onApplyTags) {
      const ok = await onApplyTags(suggestion.tags);
      if (ok) appliedParts.push(t("agent.editorUi.tagsPart", { n: suggestion.tags.length }));
    }
    if (appliedParts.length > 0) {
      const label = t("agent.editorUi.appliedParts", { parts: appliedParts.join(t("agent.editorUi.and")) });
      setMessages((prev) => prev.map((item) => (item.id === msg.id ? { ...item, appliedLabel: label, canUndo: false } : item)));
      toast.success(label);
    }
  }

  async function handleCopyMessage(msg: CopilotMessage) {
    const ok = await copyText(unwrapAssistantContentForInsert(msg.content));
    if (ok) {
      setCopiedId(msg.id);
      window.setTimeout(() => { if (alive.current) setCopiedId((cur) => (cur === msg.id ? null : cur)); }, 1500);
      toast.success(t("agent.editorUi.copiedToast"));
    } else {
      toast.error(t("common.copyFailed"));
    }
  }

  // ==================== 原有精准提案审批引擎（完整保留安全契约） ====================

  async function generate() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    cancelled.current = false;
    try {
      const scope = collaborationScope();
      const skill = selectedSkill.current;
      if (scope !== skillScope || (skill && skill.scope !== scope)) throw new Error("SCOPE_CHANGED");
      const persisted = await api.getNote(note.id);
      const handle = editor();
      const snapshot = handle?.getSnapshot?.();
      if (!alive.current || cancelled.current) return;
      if (collaborationScope() !== scope) throw new Error("SCOPE_CHANGED");
      if (!snapshot || !handle?.applyAgentEdits || !["markdown", "tiptap-json"].includes(note.contentFormat || "")) {
        throw new Error("UNSAFE_DOCUMENT");
      }
      const created = await api.agent.create({
        noteId: note.id,
        ...(skill ? { skillId: skill.id } : {}),
        instruction,
        selectedText: handle.getAgentSelection?.(),
        content: snapshot.content,
        format: note.contentFormat!,
        version: persisted.version,
      });
      runId.current = created.id;
      if (!alive.current || cancelled.current) {
        await api.agent.action(created.id, "cancel");
        return;
      }
      const latest = await api.agent.get(created.id);
      if (alive.current && !cancelled.current) setRun(latest);
    } catch (e) {
      if (alive.current) setError(errorText(e));
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function stop(action: "cancel" | "reject" = "cancel") {
    if (streaming && streamAbortRef.current) {
      streamAbortRef.current.abort();
      setStreaming(false);
    }
    cancelled.current = true;
    if (pollTimer.current) clearTimeout(pollTimer.current);
    if (runId.current) {
      try {
        const next = await api.agent.action(runId.current, action);
        if (alive.current) setRun(next);
      } catch (e) {
        if (alive.current) setError(errorText(e));
      }
    }
  }

  async function approve() {
    if (!run?.proposal || lock.current) return;
    const editsToApply = run.proposal.edits.filter((_, idx) => selectedEditIndices.has(idx));
    if (editsToApply.length === 0) {
      toast.info(t("agent.editorUi.selectEditHint"));
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const snapshot = editor()?.getSnapshot?.();
      if (!snapshot || !sameAgentSnapshot(snapshot.content, run.proposal.original, run.proposal.format)) {
        throw new Error("VERSION_CONFLICT");
      }
      const approved = await api.agent.approve(run.id, run.proposal.token, snapshot.content);
      if (!alive.current || cancelled.current) return;
      const handle = editor();
      const provenance = readAiProvenance(approved.result);
      if (!provenance) throw new Error("AI_LABELING_UNSUPPORTED");
      const finalEdits = selectedEditIndices.size === run.proposal.edits.length
        ? approved.edits
        : approved.edits.filter((_: unknown, idx: number) => selectedEditIndices.has(idx));
      if (!handle?.applyAgentEdits?.(approved.original, finalEdits, provenance)) {
        await stop();
        throw new Error("VERSION_CONFLICT");
      }
      handle.flushSave();
      setRun({ ...run, status: "applying", proposal: undefined });
      const deadline = Date.now() + 20000;
      const verify = async () => {
        if (!alive.current || cancelled.current) return;
        try {
          await api.getNote(note.id);
          try {
            const confirmed = await api.agent.action(run.id, "receipt");
            if (alive.current) setRun(confirmed);
            return;
          } catch (receiptError) {
            if (!(receiptError as Error).message.includes("SAVE_NOT_CONFIRMED")) throw receiptError;
          }
          if (Date.now() >= deadline) {
            setError(t("agent.errors.SAVE_NOT_CONFIRMED"));
            return;
          }
          pollTimer.current = setTimeout(() => { void verify(); }, 800);
        } catch (e) {
          if (alive.current) setError(errorText(e));
        }
      };
      await verify();
    } catch (e) {
      if (alive.current) setError(errorText(e));
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }

  return (
    <aside
      id="editor-ai-assistant"
      aria-label={t("agent.title")}
      onKeyDown={(event) => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
        if (event.key === "Tab" && window.matchMedia?.("(max-width: 767px)").matches) {
          const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), textarea, select:not(:disabled), summary')];
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }
      }}
      className="fixed inset-0 z-50 flex flex-col overflow-hidden border-l border-app-border bg-app-surface text-tx-primary shadow-xl md:relative md:inset-auto md:z-auto md:w-[400px] md:shrink-0 md:max-w-[50%] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
    >
      <MobileBackClose onBack={onClose} />
      {/* 顶栏 */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-app-border bg-app-bg/90 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2 font-semibold">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500/15 via-violet-500/15 to-sky-500/15 text-indigo-500 ring-1 ring-indigo-500/20">
            <Sparkles size={15} />
          </span>
          <span className="truncate">{t("agent.title")}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-pressed={autoApply}
            onClick={() => {
              const next = !autoApply;
              setAutoApply(next);
              saveAutoApplyPref(next);
              toast.info(next ? t("agent.editorUi.autoOn") : t("agent.editorUi.autoOff"));
            }}
            title={t("agent.editorUi.autoHint")}
            className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors ${
              autoApply
                ? "border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300"
                : "border-app-border bg-app-surface text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
            }`}
          >
            <Zap size={11} />
            <span>{t("agent.editorUi.autoWrite")}</span>
          </button>
          {messages.length > 0 && !streaming && (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-tx-tertiary hover:text-tx-primary"
              aria-label={t("agent.editorUi.clearChat")}
              title={t("agent.editorUi.clearThisChat")}
              onClick={() => {
                setMessages([]);
                clearCopilotHistory(skillScope, note.id);
              }}
            >
              <Trash2 size={14} />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="h-11 w-11 md:h-8 md:w-8"
            aria-label={t("agent.close")}
            title={t("agent.close")}
            onClick={onClose}
          >
            <X size={16} />
          </Button>
        </div>
      </div>

      {/* 实时作用范围胶囊栏 */}
      <div className="shrink-0 border-b border-app-border bg-app-bg/60 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-tx-secondary">{t("agent.scope.note")}</span>
          {context.selection && (
            <button
              type="button"
              onClick={() => setManualScope(effectiveScope === "selection" ? "note" : "selection")}
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                effectiveScope === "selection"
                  ? "bg-indigo-500/15 text-indigo-600 ring-1 ring-indigo-500/25 dark:text-indigo-300"
                  : "bg-app-hover text-tx-secondary hover:text-tx-primary"
              }`}
              title={t("agent.editorUi.toggleScope")}
            >
              <Scissors size={11} />
              <span>{t("agent.editorUi.selectionCount", { selection: t("agent.scope.selection"), n: context.selection.length })}</span>
            </button>
          )}
          {context.section && context.kind !== "empty" && (
            <button
              type="button"
              onClick={() => setManualScope(effectiveScope === "section" ? "note" : "section")}
              className={`inline-flex max-w-[180px] items-center gap-1 truncate rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                effectiveScope === "section"
                  ? "bg-violet-500/15 text-violet-600 ring-1 ring-violet-500/25 dark:text-violet-300"
                  : "bg-app-hover text-tx-secondary hover:text-tx-primary"
              }`}
              title={t("agent.editorUi.currentSection", { heading: context.section.heading })}
            >
              <FileText size={11} className="shrink-0" />
              <span className="truncate">{t("agent.editorUi.section", { heading: context.section.heading })}</span>
            </button>
          )}
          {effectiveScope === "note" && context.kind !== "empty" && (
            <span className="rounded-full bg-app-hover px-2 py-0.5 text-[11px] text-tx-secondary">
              {t("agent.editorUi.fullContext")}
            </span>
          )}
        </div>
        <p className="mt-1 truncate text-sm font-medium text-tx-primary" title={note.title}>
          {note.title || t("editor.untitled")}
        </p>
        {context.selection && effectiveScope === "selection" && (
          <p className="mt-1.5 line-clamp-2 break-words border-l-2 border-indigo-400/50 pl-2 text-xs text-tx-secondary">
            {context.selection}
          </p>
        )}
        {context.docLength > LONG_DOCUMENT_THRESHOLD && effectiveScope === "section" && (
          <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-300">
            {t("agent.editorUi.longDocHint", { n: context.docLength.toLocaleString() })}
          </p>
        )}
      </div>

      {/* 主体：引导/一键场景 + 多轮对话流 + 精准提案 Diff */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {!loaded && <p role="status" className="text-sm text-tx-secondary">{t("agent.loading")}</p>}
        {loaded && !enabled && !error && <p role="status" className="text-sm text-tx-secondary">{t("agent.disabled")}</p>}

        {/* 空对话且非审批中：展示场景引导 + 一键傻瓜操作 */}
        {canStart && !busy && messages.length === 0 && (
          <div className="space-y-4 py-1">
            <div>
              <h3 className="text-sm font-semibold text-tx-primary">{t(`agent.guidance.${context.kind}.title`)}</h3>
              <p className="mt-1 text-xs leading-relaxed text-tx-secondary">{t(`agent.guidance.${context.kind}.description`)}</p>
            </div>

            {/* 一键直出快捷按钮（点一下直接流式生成结果） */}
            <div>
              <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-tx-secondary">
                <Wand2 size={12} className="text-indigo-500" />
                <span>{t("agent.editorUi.quickActions")}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {copilotActions.map((act) => (
                  <button
                    key={act.id}
                    type="button"
                    disabled={busy || streaming || !enabled}
                    onClick={() => void sendCopilot({ quickAction: act.id, displayPrompt: act.promptLabel })}
                    className="inline-flex min-h-8 items-center gap-1 rounded-xl border border-indigo-500/20 bg-indigo-500/8 px-2.5 py-1 text-xs font-medium text-indigo-700 transition-all hover:border-indigo-500/40 hover:bg-indigo-500/15 active:scale-[0.98] disabled:opacity-45 dark:text-indigo-300"
                  >
                    <Sparkles size={11} />
                    <span>{t(act.labelKey)}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* 精准提案快捷模板（点击填入输入框，供审批式修改） */}
            {supportsProposal && (
              <div>
                <div className="mb-1.5 text-[11px] font-medium text-tx-tertiary">{t("agent.editorUi.proposalActions")}</div>
                <div className="flex flex-wrap gap-1.5">
                  {shortcuts.map((action) => (
                    <Button
                      key={action}
                      variant="outline"
                      size="sm"
                      className="min-h-8 whitespace-normal rounded-xl text-left text-xs"
                      disabled={busy || !enabled}
                      onClick={() => {
                        setInstruction(t(`agent.guidance.${context.kind}.prompts.${action}`));
                        inputRef.current?.focus();
                      }}
                    >
                      {t(`agent.guidance.${context.kind}.actions.${action}`)}
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 多轮对话消息流 */}
        {messages.map((msg, msgIdx) => {
          const isUser = msg.role === "user";
          const titleTags = !isUser ? parseTitleAndTagsSuggestion(msg.content) : null;
          const todos = !isUser ? extractTodosFromMarkdown(msg.content) : [];
          const isLastMsg = msgIdx === messages.length - 1;
          const isLastStreaming = streaming && isLastMsg;
          const showDiff = !isUser && Boolean(msg.sourceSelection) && diffOpenIds.has(msg.id);
          return (
            <div key={msg.id} className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}>
              <div
                className={`max-w-[95%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed break-words ${
                  isUser
                    ? "whitespace-pre-wrap bg-gradient-to-r from-indigo-500 to-violet-500 text-white shadow-sm"
                    : "w-full border border-app-border bg-app-elevated text-tx-primary shadow-xs"
                }`}
              >
                {msg.content ? (
                  isUser ? (
                    msg.content
                  ) : (
                    <CopilotMessageBody
                      content={msg.content}
                      showDiff={showDiff}
                      sourceSelection={msg.sourceSelection}
                    />
                  )
                ) : isLastStreaming ? (
                  <span className="inline-flex items-center gap-1.5 text-xs text-tx-secondary">
                    <Loader2 size={13} className="animate-spin text-indigo-500" />
                    {t("agent.editorUi.thinking")}
                  </span>
                ) : null}

                {/* 标题与标签一键应用卡片 */}
                {!isUser && !isLastStreaming && titleTags && (onApplyTitle || onApplyTags) && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-indigo-500/25 bg-indigo-500/8 p-2.5 text-xs">
                    <div className="min-w-0 flex-1 space-y-1">
                      {titleTags.title && (
                        <div className="truncate font-semibold text-tx-primary">{t("agent.editorUi.suggestedTitle", { title: titleTags.title })}</div>
                      )}
                      {titleTags.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {titleTags.tags.map((tag) => (
                            <span key={tag} className="rounded-md bg-app-bg px-1.5 py-0.5 text-[11px] text-indigo-600 dark:text-indigo-300">
                              #{tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleApplyTitleAndTags(msg)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-500 px-2.5 py-1.5 text-[11px] font-medium text-white shadow-xs hover:bg-indigo-600 active:scale-95"
                    >
                      <Tag size={12} />
                      <span>{t("agent.editorUi.apply")}</span>
                    </button>
                  </div>
                )}

                {/* 待办清单一键同步到 Nowen 任务中心 */}
                {!isUser && !isLastStreaming && todos.length > 0 && (
                  <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/8 px-2.5 py-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                      <CheckSquare size={13} />
                      {msg.syncedTodoCount
                        ? t("agent.editorUi.todosSynced", { n: msg.syncedTodoCount })
                        : t("agent.editorUi.todosFound", { n: todos.length })}
                    </span>
                    {!msg.syncedTodoCount && (
                      <button
                        type="button"
                        disabled={syncingTodosId === msg.id}
                        onClick={() => void handleSyncTodos(msg, todos)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        {syncingTodosId === msg.id ? <Loader2 size={11} className="animate-spin" /> : <CheckSquare size={11} />}
                        <span>{t("agent.editorUi.syncTodos")}</span>
                      </button>
                    )}
                  </div>
                )}

                {/* 傻瓜写入工具栏（按文档类型定制直观按钮） */}
                {!isUser && !isLastStreaming && msg.content.trim().length > 0 && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-app-border pt-2">
                    {docKind === "excel" ? (
                      <>
                        <button
                          type="button"
                          onClick={() => applyMessageToEditor(msg, "append")}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-700"
                        >
                          <ArrowDownToLine size={11} />
                          <span>{t("agent.editorUi.appendSheet")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => applyMessageToEditor(msg, "cursor")}
                          className="inline-flex items-center gap-1 rounded-lg border border-app-border bg-app-bg px-2 py-1 text-[11px] text-tx-primary hover:bg-app-hover"
                        >
                          <CornerDownLeft size={11} />
                          <span>{t("agent.editorUi.newSheet")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => applyMessageToEditor(msg, "replace")}
                          className="inline-flex items-center gap-1 rounded-lg border border-app-border bg-app-bg px-2 py-1 text-[11px] text-tx-primary hover:bg-app-hover"
                        >
                          <Replace size={11} />
                          <span>{t("agent.editorUi.replaceSheet")}</span>
                        </button>
                      </>
                    ) : docKind === "mindmap" ? (
                      <>
                        <button
                          type="button"
                          onClick={() => applyMessageToEditor(msg, "cursor")}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-500 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-600"
                        >
                          <CornerDownLeft size={11} />
                          <span>{t("agent.editorUi.expandBranch")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => applyMessageToEditor(msg, "append")}
                          className="inline-flex items-center gap-1 rounded-lg border border-app-border bg-app-bg px-2 py-1 text-[11px] text-tx-primary hover:bg-app-hover"
                        >
                          <ArrowDownToLine size={11} />
                          <span>{t("agent.editorUi.appendRoot")}</span>
                        </button>
                      </>
                    ) : docKind === "ppt" ? (
                      <>
                        <button
                          type="button"
                          onClick={() => applyMessageToEditor(msg, "append")}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-500 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-600"
                        >
                          <ArrowDownToLine size={11} />
                          <span>{t("agent.editorUi.appendSlides")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => applyMessageToEditor(msg, "cursor")}
                          className="inline-flex items-center gap-1 rounded-lg border border-app-border bg-app-bg px-2 py-1 text-[11px] text-tx-primary hover:bg-app-hover"
                        >
                          <CornerDownLeft size={11} />
                          <span>{t("agent.editorUi.insertSlides")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => applyMessageToEditor(msg, "replace")}
                          className="inline-flex items-center gap-1 rounded-lg border border-app-border bg-app-bg px-2 py-1 text-[11px] text-tx-primary hover:bg-app-hover"
                        >
                          <Replace size={11} />
                          <span>{t("agent.editorUi.replaceSlides")}</span>
                        </button>
                      </>
                    ) : context.selection ? (
                      <>
                        <button
                          type="button"
                          onClick={() => applyMessageToEditor(msg, "replace")}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-500 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-600"
                        >
                          <Replace size={11} />
                          <span>{t("agent.editorUi.replaceSelection")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => applyMessageToEditor(msg, "after")}
                          className="inline-flex items-center gap-1 rounded-lg border border-app-border bg-app-bg px-2 py-1 text-[11px] text-tx-primary hover:bg-app-hover"
                        >
                          <CornerDownLeft size={11} />
                          <span>{t("agent.editorUi.insertBelow")}</span>
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => applyMessageToEditor(msg, "cursor")}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-500 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-600"
                        >
                          <CornerDownLeft size={11} />
                          <span>{t("agent.editorUi.insertCursor")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => applyMessageToEditor(msg, "prepend")}
                          className="inline-flex items-center gap-1 rounded-lg border border-app-border bg-app-bg px-2 py-1 text-[11px] text-tx-primary hover:bg-app-hover"
                          title={t("agent.editorUi.prependHint")}
                        >
                          <ArrowUpToLine size={11} />
                          <span>{t("agent.editorUi.prepend")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => applyMessageToEditor(msg, "append")}
                          className="inline-flex items-center gap-1 rounded-lg border border-app-border bg-app-bg px-2 py-1 text-[11px] text-tx-primary hover:bg-app-hover"
                          title={t("agent.editorUi.appendHint")}
                        >
                          <ArrowDownToLine size={11} />
                          <span>{t("agent.editorUi.append")}</span>
                        </button>
                      </>
                    )}
                    {msg.sourceSelection && (
                      <button
                        type="button"
                        onClick={() => {
                          setDiffOpenIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(msg.id)) next.delete(msg.id);
                            else next.add(msg.id);
                            return next;
                          });
                        }}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition-colors ${
                          showDiff
                            ? "border-indigo-500/40 bg-indigo-500/12 text-indigo-600 dark:text-indigo-300"
                            : "border-app-border bg-app-bg text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
                        }`}
                        title={t("agent.editorUi.compareHint")}
                      >
                        <GitCompare size={11} />
                        <span>{showDiff ? t("agent.editorUi.preview") : t("agent.editorUi.compare")}</span>
                      </button>
                    )}
                    {onSaveAsNote && msg.content.trim().length >= 30 && !msg.savedNoteTitle && (
                      <button
                        type="button"
                        disabled={savingNoteId === msg.id}
                        onClick={() => void handleSaveMessageAsNote(msg)}
                        className="inline-flex items-center gap-1 rounded-lg border border-app-border bg-app-bg px-2 py-1 text-[11px] text-tx-secondary hover:bg-app-hover hover:text-tx-primary disabled:opacity-45"
                        title={t("agent.editorUi.saveNoteHint")}
                      >
                        {savingNoteId === msg.id ? <Loader2 size={11} className="animate-spin" /> : <FilePlus2 size={11} />}
                        <span>{t("agent.editorUi.saveNote")}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={streaming || busy || !enabled}
                      onClick={() => handleRegenerate(msgIdx)}
                      className="inline-flex items-center gap-1 rounded-lg border border-app-border bg-app-bg px-2 py-1 text-[11px] text-tx-secondary hover:bg-app-hover hover:text-tx-primary disabled:opacity-45"
                      title={t("agent.editorUi.retryHint")}
                    >
                      <RefreshCw size={11} />
                      <span>{t("agent.editorUi.retry")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyMessage(msg)}
                      className="ml-auto inline-flex items-center gap-1 rounded-lg border border-app-border bg-app-bg px-2 py-1 text-[11px] text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
                    >
                      {copiedId === msg.id ? <Check size={11} className="text-emerald-500" /> : <Copy size={11} />}
                      <span>{copiedId === msg.id ? t("common.copied") : t("common.copy")}</span>
                    </button>
                  </div>
                )}

                {!isUser && msg.savedNoteTitle && (
                  <div className="mt-2 flex items-center gap-1.5 rounded-lg bg-sky-500/10 px-2.5 py-1 text-[11px] text-sky-700 dark:text-sky-300">
                    <FilePlus2 size={11} />
                    <span className="truncate">{t("agent.editorUi.savedNote", { title: msg.savedNoteTitle })}</span>
                  </div>
                )}

                {/* 应用状态与一键撤回条 */}
                {!isUser && msg.appliedLabel && (
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                    <span className="inline-flex items-center gap-1">
                      <Check size={12} />
                      {msg.appliedLabel}
                    </span>
                    {msg.canUndo && (
                      <button
                        type="button"
                        onClick={() => handleUndoApplied(msg.id)}
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 font-medium hover:bg-emerald-500/25"
                      >
                        <Undo2 size={11} />
                        <span>{t("agent.editorUi.undo")}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* 最后一条 AI 回复下方：轻量追问微调胶囊 */}
              {!isUser && isLastMsg && !streaming && !busy && enabled && msg.content.trim().length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1 px-0.5">
                  {FOLLOW_UP_REFINEMENTS.map((chip) => (
                    <button
                      key={chip.labelKey}
                      type="button"
                      onClick={() => void sendCopilot({ displayPrompt: chip.prompt })}
                      className="rounded-full border border-app-border bg-app-bg px-2 py-0.5 text-[11px] text-tx-secondary transition-colors hover:border-indigo-400/50 hover:text-indigo-600 dark:hover:text-indigo-300"
                    >
                      {t(chip.labelKey)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {/* 精准提案状态与逐条 Diff 卡片（100% 保留审批安全链路） */}
        {run && <p role="status" className="text-xs font-medium text-tx-secondary">{t(`agent.states.${run.status}`)}</p>}
        {steps.map((step) => (
          <div className="rounded-xl border border-app-border bg-app-bg/70 p-2 text-xs text-tx-secondary" key={step.sequence}>
            {t(`agent.tools.${step.toolName}`, { defaultValue: t("agent.step") })} ·{" "}
            {t(`agent.states.${step.status === "running" && run && ["failed", "cancelled", "interrupted"].includes(run.status) ? run.status : step.status}`)}
          </div>
        ))}
        {run?.proposal?.edits.map((edit, index) => {
          const checked = selectedEditIndices.has(index);
          return (
            <div
              className={`rounded-xl border p-2.5 text-sm whitespace-pre-wrap break-words transition-colors ${
                checked ? "border-indigo-500/35 bg-app-elevated" : "border-app-border bg-app-bg/40 opacity-60"
              }`}
              key={index}
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-tx-secondary">
                  <input
                    type="checkbox"
                    className="accent-indigo-600"
                    checked={checked}
                    onChange={(e) => {
                      setSelectedEditIndices((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(index);
                        else next.delete(index);
                        return next;
                      });
                    }}
                  />
                  <span>{t("agent.editorUi.edit", { n: index + 1 })}</span>
                </label>
                {edit.before && editor()?.scrollToText && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!editor()?.scrollToText?.(edit.before)) {
                        toast.info(t("agent.editorUi.locateFailed"));
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-indigo-600 hover:bg-indigo-500/10 dark:text-indigo-300"
                  >
                    <LocateFixed size={11} />
                    <span>{t("agent.editorUi.locate")}</span>
                  </button>
                )}
              </div>
              <div className="text-xs text-tx-secondary">{t("agent.before")}</div>
              <del className="block rounded bg-red-500/10 px-1.5 py-1 text-xs">{edit.before || t("agent.emptyNote")}</del>
              <div className="mt-1.5 text-xs text-tx-secondary">{t("agent.after")}</div>
              <AiGeneratedNotice />
              <ins className="block rounded bg-green-500/10 px-1.5 py-1 text-xs no-underline">{edit.after}</ins>
            </div>
          );
        })}

        {(error || run?.errorCode) && (
          <p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-300">
            {error || errorText({ code: run?.errorCode })}
          </p>
        )}
        {run?.status === "completed" && (
          <p className="rounded-xl bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">{t("agent.saved")}</p>
        )}
        <div ref={scrollEndRef} />
      </div>

      {/* 底部输入与控制区 */}
      <div className="shrink-0 border-t border-app-border bg-app-bg/90 p-3.5">
        {run?.status === "waiting_approval" && (
          <div className="flex flex-wrap items-center gap-2 pb-3">
            <Button size="sm" disabled={busy || selectedEditIndices.size === 0} onClick={() => void approve()}>
              {t("agent.accept")}
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void stop("reject")}>
              {t("agent.reject")}
            </Button>
            {run.proposal && run.proposal.edits.length > 1 && (
              <span className="ml-auto text-[11px] text-tx-secondary">
                {t("agent.editorUi.selectedEdits", { selected: selectedEditIndices.size, total: run.proposal.edits.length })}
              </span>
            )}
          </div>
        )}

        {/* 已 @ 引用的参考笔记胶囊 */}
        {references.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {references.map((refNote) => (
              <span
                key={refNote.id}
                className="inline-flex max-w-full items-center gap-1 rounded-lg border border-indigo-500/25 bg-indigo-500/8 px-2 py-0.5 text-[11px] text-indigo-700 dark:text-indigo-300"
              >
                <AtSign size={10} className="shrink-0" />
                <span className="truncate">{refNote.title}</span>
                <button
                  type="button"
                  aria-label={t("agent.editorUi.removeReference", { title: refNote.title })}
                  onClick={() => setReferences((prev) => prev.filter((item) => item.id !== refNote.id))}
                  className="ml-0.5 hover:text-rose-500"
                >
                  <X size={10} />
                </button>
              </span>
            ))}
          </div>
        )}

        {/* @ 引用笔记选择器 */}
        {refPickerOpen && (
          <div className="mb-2 rounded-xl border border-app-border bg-app-elevated p-2 shadow-md">
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={refQuery}
                onChange={(e) => setRefQuery(e.target.value)}
                placeholder={t("agent.editorUi.searchReferences")}
                className="min-w-0 flex-1 rounded-lg border border-app-border bg-app-bg px-2.5 py-1 text-xs text-tx-primary outline-none focus:border-indigo-400"
                autoFocus
              />
              <button
                type="button"
                onClick={() => setRefPickerOpen(false)}
                className="rounded-md p-1 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
              >
                <X size={13} />
              </button>
            </div>
            <div className="mt-1.5 max-h-36 space-y-0.5 overflow-y-auto">
              {refLoading ? (
                <p className="px-2 py-1.5 text-[11px] text-tx-tertiary">{t("agent.editorUi.searching")}</p>
              ) : refCandidates.length === 0 ? (
                <p className="px-2 py-1.5 text-[11px] text-tx-tertiary">{t("agent.editorUi.noReferences")}</p>
              ) : (
                refCandidates.map((cand) => {
                  const picked = references.some((r) => r.id === cand.id);
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      disabled={picked || references.length >= 3}
                      onClick={() => {
                        setReferences((prev) => (prev.length >= 3 || prev.some((r) => r.id === cand.id) ? prev : [...prev, cand]));
                        setRefPickerOpen(false);
                        setRefQuery("");
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-tx-primary hover:bg-app-hover disabled:opacity-45"
                    >
                      <span className="truncate">{cand.title}</span>
                      {picked && <Check size={12} className="shrink-0 text-emerald-500" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* 对话已有消息时也提供紧凑的一键快捷条 */}
        {messages.length > 0 && !streaming && (
          <div className="mb-2 flex gap-1 overflow-x-auto pb-0.5">
            {copilotActions.slice(0, 4).map((act) => (
              <button
                key={act.id}
                type="button"
                disabled={busy || streaming || !enabled}
                onClick={() => void sendCopilot({ quickAction: act.id, displayPrompt: act.promptLabel })}
                className="shrink-0 rounded-lg border border-app-border bg-app-surface px-2 py-0.5 text-[11px] text-tx-secondary hover:border-indigo-400/50 hover:text-tx-primary disabled:opacity-40"
              >
                {t(act.labelKey)}
              </button>
            ))}
          </div>
        )}

        {/* Skill 选择器（保持紧凑且保留无障碍 aria-label） */}
        <div className="mb-2">
          <ChatSkillsPicker
            key={skillScope}
            scope={skillScope}
            onSelect={(id) => {
              selectedSkill.current = id ? { id, scope: skillScope } : null;
            }}
          />
        </div>

        <label className="sr-only" htmlFor="agent-instruction">{t("agent.request")}</label>
        <textarea
          ref={inputRef}
          id="agent-instruction"
          className="min-h-20 max-h-44 w-full resize-y rounded-xl border border-app-border bg-app-elevated p-3 text-sm text-tx-primary placeholder:text-tx-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/30"
          maxLength={4000}
          value={instruction}
          onFocus={() => { if (canStart) setContext(readContext()); }}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (enabled && !busy && !streaming && instruction.trim()) {
                void sendCopilot();
              }
            }
          }}
          placeholder={
            context.selection
              ? t("agent.editorUi.selectionPlaceholder")
              : t(`agent.guidance.${context.kind}.placeholder`)
          }
        />

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busy || streaming || !enabled}
            onClick={() => setRefPickerOpen((v) => !v)}
            className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-xs transition-colors ${
              refPickerOpen || references.length > 0
                ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"
                : "border-app-border bg-app-surface text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
            }`}
            title={t("agent.editorUi.referenceHint")}
          >
            <AtSign size={12} />
            <span>{t("agent.editorUi.reference")}{references.length > 0 ? ` (${references.length})` : ""}</span>
          </button>

          <div className="ml-auto flex items-center gap-1.5">
            {supportsProposal && (
              <Button
                size="sm"
                variant="outline"
                disabled={!enabled || busy || streaming || !canStart || !instruction.trim()}
                onClick={() => void generate()}
                title={t("agent.editorUi.proposalHint")}
              >
                {run ? t("agent.regenerate") : t("agent.generate")}
              </Button>
            )}
            {(!canStart || busy || streaming) ? (
              <Button size="sm" variant="outline" onClick={() => void stop()}>
                <Square size={12} className="mr-1" />
                {t("agent.stop")}
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={!enabled || busy || streaming || !instruction.trim()}
                onClick={() => void sendCopilot()}
                className="gap-1 bg-gradient-to-r from-indigo-500 to-violet-500 text-white hover:brightness-105"
              >
                <Send size={12} />
                <span>{t("agent.editorUi.send")}</span>
              </Button>
            )}
          </div>
        </div>

        <details className="mt-2.5 text-[11px] leading-relaxed text-tx-tertiary">
          <summary className="cursor-pointer rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent-primary">
            {t("agent.privacySummary")}
          </summary>
          <p className="pt-1.5 text-tx-secondary">{t("agent.privacy")}</p>
        </details>
      </div>
    </aside>
  );
}
