import { getBaseUrl } from "@/lib/api";
import { fetchWithAuthRefresh, getAccessToken } from "@/lib/authSession";

export type EditorCopilotAction =
  | "polish"
  | "shorten"
  | "expand"
  | "fix"
  | "translate_en"
  | "translate_zh"
  | "summarize"
  | "structure"
  | "todos"
  | "table"
  | "title_tags"
  | "draft"
  | "outline"
  | "continue"
  | "explain"
  | "ppt_slides"
  | "excel_analyze"
  | "excel_formula"
  | "excel_table"
  | "mindmap_expand"
  | "mindmap_brainstorm"
  | "mindmap_plan";

export type EditorCopilotScope = "selection" | "section" | "note" | "empty";

export interface CopilotMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  quickAction?: EditorCopilotAction;
  sourceSelection?: string;
  appliedLabel?: string;
  canUndo?: boolean;
  syncedTodoCount?: number;
  savedNoteTitle?: string;
  createdAt: number;
}

export interface ExternalCopilotRequest {
  id: number;
  quickAction?: EditorCopilotAction;
  prompt?: string;
  focusInput?: boolean;
}

export const FOLLOW_UP_REFINEMENTS: Array<{ label: string; labelKey: string; prompt: string }> = [
  { label: "更简洁", labelKey: "agent.editorUi.refineConcise", prompt: "把上面这版压缩得更精炼，保留关键信息" },
  { label: "更正式", labelKey: "agent.editorUi.refineFormal", prompt: "把上面这版改写得更正式、专业" },
  { label: "更口语", labelKey: "agent.editorUi.refineCasual", prompt: "把上面这版改写得更自然、易读、口语化" },
  { label: "补例子", labelKey: "agent.editorUi.refineExamples", prompt: "为上面这版补充 1～2 个具体示例或支撑细节" },
];

export interface CopilotQuickActionDef {
  id: EditorCopilotAction;
  label: string;
  labelKey: string;
  promptLabel: string;
}

export const QUICK_ACTIONS_BY_CONTEXT: Record<EditorCopilotScope | "ppt" | "excel" | "mindmap", CopilotQuickActionDef[]> = {
  empty: [
    { id: "draft", label: "起草初稿", labelKey: "agent.editorUi.quickDraft", promptLabel: "帮我起草一篇完整初稿" },
    { id: "outline", label: "生成大纲", labelKey: "agent.editorUi.quickOutline", promptLabel: "帮我生成清晰的写作大纲" },
    { id: "todos", label: "拆解清单", labelKey: "agent.editorUi.quickTodoList", promptLabel: "帮我列出一份可执行待办清单" },
  ],
  selection: [
    { id: "polish", label: "润色改写", labelKey: "agent.editorUi.quickPolishSelection", promptLabel: "润色选中内容，让表达更自然专业" },
    { id: "shorten", label: "精简压缩", labelKey: "agent.editorUi.quickShorten", promptLabel: "精简压缩选中内容，保留核心要点" },
    { id: "expand", label: "扩写细节", labelKey: "agent.editorUi.quickExpand", promptLabel: "扩写选中内容，补充细节和论据" },
    { id: "fix", label: "纠错排版", labelKey: "agent.editorUi.quickFix", promptLabel: "修正错别字、语法与标点排版" },
    { id: "translate_en", label: "译为英文", labelKey: "agent.editorUi.quickTranslateEN", promptLabel: "把选中内容翻译成地道英文" },
    { id: "translate_zh", label: "译为中文", labelKey: "agent.editorUi.quickTranslateZH", promptLabel: "把选中内容翻译成流畅中文" },
    { id: "explain", label: "解释这段", labelKey: "agent.editorUi.quickExplain", promptLabel: "用通俗易懂的方式解释这段内容" },
  ],
  section: [
    { id: "polish", label: "润色本节", labelKey: "agent.editorUi.quickPolishSection", promptLabel: "润色当前章节表达" },
    { id: "summarize", label: "提炼摘要", labelKey: "agent.editorUi.quickSectionSummary", promptLabel: "提炼当前章节核心摘要" },
    { id: "structure", label: "整理结构", labelKey: "agent.editorUi.quickStructure", promptLabel: "重新梳理当前章节结构" },
    { id: "todos", label: "提取待办", labelKey: "agent.editorUi.quickExtractTodos", promptLabel: "从当前章节提取待办清单" },
    { id: "continue", label: "续写下段", labelKey: "agent.editorUi.quickContinueSection", promptLabel: "承接当前章节继续往后写" },
    { id: "table", label: "转为表格", labelKey: "agent.editorUi.quickTable", promptLabel: "把当前章节信息整理成表格" },
  ],
  note: [
    { id: "summarize", label: "生成摘要", labelKey: "agent.editorUi.quickSummary", promptLabel: "提炼全文摘要（适合插入文首）" },
    { id: "structure", label: "整理结构", labelKey: "agent.editorUi.quickStructure", promptLabel: "梳理全文逻辑与标题层级" },
    { id: "todos", label: "提取待办", labelKey: "agent.editorUi.quickExtractTodos", promptLabel: "提取全文所有可执行待办清单" },
    { id: "title_tags", label: "标题与标签", labelKey: "agent.editorUi.quickTitleTags", promptLabel: "为这篇笔记生成精炼标题与标签" },
    { id: "continue", label: "智能续写", labelKey: "agent.editorUi.quickContinue", promptLabel: "承接当前文档续写下一部分" },
    { id: "table", label: "转为表格", labelKey: "agent.editorUi.quickTable", promptLabel: "把关键内容提炼为 Markdown 表格" },
  ],
  ppt: [
    { id: "ppt_slides", label: "生成分页大纲", labelKey: "agent.editorUi.quickSlidesOutline", promptLabel: "帮我生成清晰的 PPT 分页大纲与要点" },
    { id: "polish", label: "润色文案", labelKey: "agent.editorUi.quickPolishSlides", promptLabel: "精炼并润色幻灯片表达" },
    { id: "summarize", label: "提炼要点", labelKey: "agent.editorUi.quickSlidePoints", promptLabel: "提炼适合演示的核心要点" },
    { id: "title_tags", label: "标题与标签", labelKey: "agent.editorUi.quickTitleTags", promptLabel: "生成精炼演示标题与标签" },
  ],
  excel: [
    { id: "excel_analyze", label: "分析数据洞察", labelKey: "agent.editorUi.quickAnalyze", promptLabel: "分析当前表格的数据趋势、异常与核心结论" },
    { id: "excel_formula", label: "生成公式", labelKey: "agent.editorUi.quickFormula", promptLabel: "针对当前表格推荐实用的汇总与计算公式" },
    { id: "excel_table", label: "生成表格数据", labelKey: "agent.editorUi.quickExcelData", promptLabel: "帮我生成一份可直接写入表格的规范数据表（含汇总公式）" },
    { id: "summarize", label: "提炼汇报摘要", labelKey: "agent.editorUi.quickExcelSummary", promptLabel: "根据表格数据写一段可直接汇报的结论摘要" },
  ],
  mindmap: [
    { id: "mindmap_expand", label: "扩展子分支", labelKey: "agent.editorUi.quickMindmapExpand", promptLabel: "围绕当前选中节点扩展 4~6 个逻辑清晰的子分支" },
    { id: "mindmap_brainstorm", label: "头脑风暴", labelKey: "agent.editorUi.quickBrainstorm", promptLabel: "围绕主题进行多维度头脑风暴并输出分支树" },
    { id: "mindmap_plan", label: "生成行动计划", labelKey: "agent.editorUi.quickMindmapPlan", promptLabel: "把当前导图内容整理为分阶段行动计划分支" },
    { id: "summarize", label: "总结导图", labelKey: "agent.editorUi.quickMindmapSummary", promptLabel: "总结整张思维导图的核心结构与结论" },
  ],
};

export interface TitleAndTagsSuggestion {
  title?: string;
  tags: string[];
}

/** 从 AI 回复中解析建议的「标题 + 标签」（支持中英文格式）。 */
export function parseTitleAndTagsSuggestion(text: string): TitleAndTagsSuggestion | null {
  if (!text || !text.trim()) return null;
  const titleMatch = /(?:^|\n)\s*(?:标题|Title)\s*[:：]\s*(.+)/i.exec(text);
  const tagsMatch = /(?:^|\n)\s*(?:标签|Tags?)\s*[:：]\s*(.+)/i.exec(text);
  const title = titleMatch?.[1]?.trim().replace(/^["'“”《》]+|["'“”《》]+$/g, "").trim();
  const tags = tagsMatch?.[1]
    ? tagsMatch[1]
        .split(/[,，、#;；\s]+/)
        .map((s) => s.trim().replace(/^#/, ""))
        .filter((s) => s.length > 0 && s.length <= 24)
        .slice(0, 6)
    : [];
  if (!title && tags.length === 0) return null;
  return { ...(title ? { title } : {}), tags };
}

/** 清理模型偶发包裹的最外层 ```markdown 围栏，避免写入正文时多出代码块标记。 */
export function unwrapAssistantContentForInsert(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:markdown|md|text|txt)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

const HISTORY_PREFIX = "nowen-editor-copilot:v1:";
const MAX_STORED_MESSAGES = 20;

export function loadCopilotHistory(scope: string, noteId: string): CopilotMessage[] {
  if (typeof localStorage === "undefined" || !scope || !noteId) return [];
  try {
    const raw = localStorage.getItem(`${HISTORY_PREFIX}${scope}:${noteId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is CopilotMessage =>
        Boolean(item)
        && typeof item.id === "string"
        && (item.role === "user" || item.role === "assistant")
        && typeof item.content === "string"
        && item.content.length > 0,
      )
      .slice(-MAX_STORED_MESSAGES);
  } catch {
    return [];
  }
}

export function saveCopilotHistory(scope: string, noteId: string, messages: CopilotMessage[]): void {
  if (typeof localStorage === "undefined" || !scope || !noteId) return;
  try {
    const trimmed = messages
      .filter((m) => m.content.trim().length > 0)
      .slice(-MAX_STORED_MESSAGES)
      .map(({ id, role, content, quickAction, appliedLabel, createdAt }) => ({
        id,
        role,
        content,
        ...(quickAction ? { quickAction } : {}),
        ...(appliedLabel ? { appliedLabel } : {}),
        createdAt,
      }));
    if (trimmed.length === 0) {
      localStorage.removeItem(`${HISTORY_PREFIX}${scope}:${noteId}`);
    } else {
      localStorage.setItem(`${HISTORY_PREFIX}${scope}:${noteId}`, JSON.stringify(trimmed));
    }
  } catch {
    // 忽略浏览器存储配额异常
  }
}

export function clearCopilotHistory(scope: string, noteId: string): void {
  if (typeof localStorage === "undefined" || !scope || !noteId) return;
  try {
    localStorage.removeItem(`${HISTORY_PREFIX}${scope}:${noteId}`);
  } catch {
    /* ignore */
  }
}

const AUTO_APPLY_KEY = "nowen-editor-copilot:auto-apply:v1";

export function loadAutoApplyPref(): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    return localStorage.getItem(AUTO_APPLY_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveAutoApplyPref(enabled: boolean): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(AUTO_APPLY_KEY, enabled ? "1" : "0");
  } catch {
    /* ignore */
  }
}

/** 从 AI 输出的 Markdown 中提取未完成待办事项（`- [ ] ...`），去重且清理常见 Markdown 格式符。 */
export function extractTodosFromMarkdown(text: string): string[] {
  if (!text || !text.trim()) return [];
  const results: string[] = [];
  const seen = new Set<string>();
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  for (const raw of lines) {
    const match = /^\s*[-*+]\s*\[\s\]\s+(.+)$/.exec(raw);
    if (!match) continue;
    const cleaned = match[1]
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .trim()
      .slice(0, 200);
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      results.push(cleaned);
    }
    if (results.length >= 20) break;
  }
  return results;
}

/** 从 AI 输出内容推导适合作为新笔记标题的简洁标题。 */
export function deriveTitleFromMarkdown(text: string, fallback = "AI 生成笔记"): string {
  const clean = unwrapAssistantContentForInsert(text);
  const lines = clean.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    if (/^[-*_]{3,}$/.test(line) || /^\|/.test(line) || /^```/.test(line)) continue;
    const stripped = line
      .replace(/^#+\s*/, "")
      .replace(/^[-*+]\s*(\[[ xX]\]\s*)?/, "")
      .replace(/^\d+[.)、]\s*/, "")
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .trim();
    if (stripped.length >= 2) {
      return stripped.slice(0, 60);
    }
  }
  return fallback;
}

export interface InlineDiffSegment {
  type: "equal" | "del" | "add";
  text: string;
}

/**
 * 轻量逐行/逐片段 Diff，用于气泡内「对比原文」红绿预览。
 * 超长文本自动降级为整块删除+新增，避免大矩阵卡顿。
 */
export function computeInlineDiffSegments(before: string, after: string): InlineDiffSegment[] {
  const aText = before.replace(/\r\n/g, "\n").trim();
  const bText = after.replace(/\r\n/g, "\n").trim();
  if (aText === bText) return aText ? [{ type: "equal", text: aText }] : [];
  if (!aText) return [{ type: "add", text: bText }];
  if (!bText) return [{ type: "del", text: aText }];

  const tokenize = (s: string): string[] => {
    const hasMultiLine = s.includes("\n");
    if (hasMultiLine) return s.split("\n");
    // 单行按中英文标点/词块切分，便于阅读
    return s.split(/(?<=[，。！？；、,.!?;:\s])/).filter(Boolean);
  };

  const a = tokenize(aText);
  const b = tokenize(bText);
  if (a.length * b.length > 25_000) {
    return [
      { type: "del", text: aText },
      { type: "add", text: bText },
    ];
  }

  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const joiner = aText.includes("\n") || bText.includes("\n") ? "\n" : "";
  const raw: InlineDiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      raw.push({ type: "equal", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      raw.push({ type: "del", text: a[i] });
      i++;
    } else {
      raw.push({ type: "add", text: b[j] });
      j++;
    }
  }
  while (i < m) raw.push({ type: "del", text: a[i++] });
  while (j < n) raw.push({ type: "add", text: b[j++] });

  // 合并相邻同类片段
  const merged: InlineDiffSegment[] = [];
  for (const seg of raw) {
    const prev = merged[merged.length - 1];
    if (prev && prev.type === seg.type) {
      prev.text = joiner ? `${prev.text}${joiner}${seg.text}` : `${prev.text}${seg.text}`;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

export interface StreamEditorCopilotParams {
  noteId?: string;
  noteTitle?: string;
  noteType?: "normal" | "word" | "ppt" | "excel" | "mindmap";
  contentFormat?: string;
  scope: EditorCopilotScope;
  selectedText?: string;
  sectionHeading?: string;
  sectionText?: string;
  documentExcerpt?: string;
  quickAction?: EditorCopilotAction;
  skillId?: string;
  referenceNoteIds?: string[];
  messages: Array<{ role: "user" | "assistant"; content: string }>;
}

/**
 * 调用后端流式 `/api/ai/editor-copilot` 接口并实时回调增量文本。
 */
export async function streamEditorCopilot(
  params: StreamEditorCopilotParams,
  options: { onChunk: (delta: string) => void; signal?: AbortSignal },
): Promise<string> {
  const apiBase = getBaseUrl();
  const token = getAccessToken();
  const response = await fetchWithAuthRefresh(
    `${apiBase}/ai/editor-copilot`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(params),
      signal: options.signal,
    },
    apiBase,
  );

  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string; code?: string };
    const err = new Error(body.error || body.code || `AI 请求失败 (${response.status})`) as Error & { code?: string };
    err.code = body.code;
    throw err;
  }

  const reader = response.body?.getReader();
  if (!reader) {
    const fallbackText = await response.text();
    if (fallbackText) options.onChunk(fallbackText);
    return fallbackText;
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let fullText = "";

  const processLine = (line: string) => {
    if (!line.startsWith("data:")) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") return;
    try {
      const parsed = JSON.parse(payload) as { t?: string; error?: string };
      if (typeof parsed.t === "string" && parsed.t.length > 0) {
        fullText += parsed.t;
        options.onChunk(parsed.t);
      } else if (typeof parsed.error === "string") {
        throw new Error(parsed.error);
      }
    } catch (parseErr) {
      if (parseErr instanceof SyntaxError) {
        fullText += payload;
        options.onChunk(payload);
      } else {
        throw parseErr;
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf("\n");
    while (idx >= 0) {
      const line = buffer.slice(0, idx).replace(/\r$/, "");
      buffer = buffer.slice(idx + 1);
      processLine(line);
      idx = buffer.indexOf("\n");
    }
  }
  if (buffer.trim()) processLine(buffer.trim());
  return fullText;
}
