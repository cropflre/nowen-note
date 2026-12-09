import { getBaseUrl } from "@/lib/api";
import { fetchWithAuthRefresh, getAccessToken } from "@/lib/authSession";
import type {
  ContextPackRequest,
  ForeshadowingStatus,
  LineRange,
  NovelAction,
  NovelBible,
  NovelCharacter,
  NovelForeshadowing,
  NovelLine,
  NovelProjectInfo,
  NovelPromptTemplates,
  NovelRuleOverrides,
  NovelStateDiff,
  NovelStyleAnchor,
  StateDiffPlan,
} from "@/lib/novelEngine";

/* ------------------------------------------------------------------ 类型 */

interface NovelProjectBinding {
  workspaceId: string | null;
  notebookId: string | null;
  tagId: string | null;
  revision: number;
  canEdit: boolean;
  canDelete: boolean;
}

export interface NovelProjectSummary extends NovelProjectBinding {
  id: string;
  title: string;
  synopsis: string;
  currentChapter: number | null;
  counts: { characters: number; foreshadowings: number; overdue: number; styleAnchors: number };
}

/** 结构上就是 NovelBible，可直接交给共享引擎 */
export interface NovelProjectDetail extends NovelBible {
  project: NovelProjectInfo & NovelProjectBinding & { prompts: NovelPromptTemplates };
}

export interface NovelProjectInput {
  title: string;
  synopsis: string;
  notebookId: string | null;
  tagId: string | null;
  currentChapter: number | null;
  rules: NovelRuleOverrides;
  prompts: NovelPromptTemplates;
}

export type NovelCharacterInput = Partial<Omit<NovelCharacter, "id">>;
export type NovelForeshadowingInput = Partial<Omit<NovelForeshadowing, "id">>;
export type NovelStyleAnchorInput = Partial<Omit<NovelStyleAnchor, "id">>;

interface NovelItemInputs {
  characters: NovelCharacterInput;
  foreshadowings: NovelForeshadowingInput;
  "style-anchors": NovelStyleAnchorInput;
}
export type NovelItemKind = keyof NovelItemInputs;

/** 导出文件的内容由服务端校验，前端只负责原样搬运 */
export type NovelBundleFile = Record<string, unknown>;

export class NovelStudioApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = "NovelStudioApiError";
  }
}

/* ------------------------------------------------------------------ 请求 */

async function send(path: string, init: RequestInit): Promise<Response> {
  const baseUrl = getBaseUrl();
  const token = getAccessToken();
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetchWithAuthRefresh(
    `${baseUrl}/novel-studio${path}`,
    { ...init, headers, cache: "no-store" },
    baseUrl,
  );
  if (baseUrl !== getBaseUrl()) throw new NovelStudioApiError("服务器已切换，请重新打开网文工坊", 0);
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string; code?: string };
    throw new NovelStudioApiError(body.error || `请求失败 (${response.status})`, response.status, body.code);
  }
  return response;
}

async function request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await send(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return await response.json() as T;
}

const project = (id: string, rest = "") => `/projects/${encodeURIComponent(id)}${rest}`;

export const novelStudioApi = {
  list(input: { workspaceId: string | null; noteId: string }) {
    const query = new URLSearchParams({ workspaceId: input.workspaceId || "personal", noteId: input.noteId });
    return request<{ projects: NovelProjectSummary[]; matchedProjectId: string | null }>(`/projects?${query}`);
  },
  get(id: string) {
    return request<NovelProjectDetail>(project(id));
  },
  create(input: Partial<NovelProjectInput> & { title: string; workspaceId: string | null }) {
    return request<NovelProjectDetail>("/projects", "POST", input);
  },
  update(id: string, input: Partial<NovelProjectInput>) {
    return request<NovelProjectDetail>(project(id), "PUT", input);
  },
  remove(id: string) {
    return request<{ success: true }>(project(id), "DELETE");
  },
  exportBundle(id: string) {
    return request<NovelBundleFile>(project(id, "/export"));
  },
  importAsNew(input: { bundle: NovelBundleFile; workspaceId: string | null; notebookId?: string | null }) {
    return request<NovelProjectDetail>("/projects/import", "POST", input);
  },
  importInto(id: string, bundle: NovelBundleFile, mode: "merge" | "replace") {
    return request<NovelProjectDetail>(project(id, "/import"), "POST", { bundle, mode });
  },
  saveItem<K extends NovelItemKind>(id: string, kind: K, itemId: string | null, input: NovelItemInputs[K]) {
    const path = `/${kind}${itemId ? `/${encodeURIComponent(itemId)}` : ""}`;
    return request<unknown>(project(id, path), itemId ? "PUT" : "POST", input);
  },
  removeItem(id: string, kind: NovelItemKind, itemId: string) {
    return request<{ success: true }>(project(id, `/${kind}/${encodeURIComponent(itemId)}`), "DELETE");
  },
  setForeshadowingStatus(id: string, itemId: string, input: { status: ForeshadowingStatus; chapter?: number | null }) {
    return request<unknown>(project(id, `/foreshadowings/${encodeURIComponent(itemId)}/status`), "POST", input);
  },
  applyStateDiff(id: string, diff: NovelStateDiff, expectedRevision: number) {
    return request<NovelProjectDetail & { plan: StateDiffPlan }>(
      project(id, "/state-diff/apply"),
      "POST",
      { diff, confirmed: true, expectedRevision },
    );
  },
};

/* ------------------------------------------------------------------ 流式写作 */

export interface NovelActionInput {
  action: NovelAction;
  projectId?: string;
  noteId?: string;
  lines?: readonly NovelLine[];
  range?: LineRange;
  context?: ContextPackRequest;
  beats?: string;
  targetWords?: number;
  continueFromText?: boolean;
  instruction?: string;
  strictMode?: boolean;
  /** 没有关联作品时随请求带上本机保存的质检规则 */
  rules?: NovelRuleOverrides;
}

/** 逐行喂入 SSE 文本；服务端以 error 事件报告中断，以 done 事件表示完整结束。 */
function createSseReader(onText: (text: string) => void) {
  let buffer = "";
  let event = "";
  let data: string[] = [];
  let finished = false;

  const dispatch = () => {
    const payload = data.join("\n");
    const name = event || "message";
    event = "";
    data = [];
    if (name === "error") throw new Error(payload || "AI 请求失败");
    if (name === "done") finished = true;
    else if (payload) {
      const { t } = JSON.parse(payload) as { t?: unknown };
      if (typeof t === "string" && t) onText(t);
    }
  };
  const readLine = (line: string) => {
    if (!line) {
      if (event || data.length > 0) dispatch();
    } else if (line.indexOf("event:") === 0) event = line.slice(6).trim();
    else if (line.indexOf("data:") === 0) data.push(line.slice(5).replace(/^ /, ""));
  };
  return {
    push(chunk: string) {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      lines.forEach((line) => readLine(line.replace(/\r$/, "")));
    },
    end() {
      if (buffer) readLine(buffer.replace(/\r$/, ""));
      readLine("");
      if (!finished) throw new Error("连接中断，已收到的内容不完整，请重试");
    },
  };
}

/** 执行一个写作动作，返回完整输出；中途断开或出错会抛错，已收到的内容由 onText 交给调用方。 */
export async function streamNovelAction(
  input: NovelActionInput,
  options: { onText: (delta: string) => void; signal: AbortSignal },
): Promise<string> {
  const response = await send("/ai/stream", {
    method: "POST",
    signal: options.signal,
    // 服务端只认行文本与类型，不接受遮罩等内部字段
    body: JSON.stringify({
      ...input,
      ...(input.lines ? { lines: input.lines.map(({ text, kind }) => ({ text, kind })) } : {}),
    }),
  });
  let output = "";
  const sse = createSseReader((delta) => {
    output += delta;
    options.onText(delta);
  });
  const reader = response.body?.getReader();
  if (!reader) {
    // 部分 WebView 不支持流式读取，退回一次性读完
    sse.push(await response.text());
  } else {
    const decoder = new TextDecoder();
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      sse.push(decoder.decode(chunk.value, { stream: true }));
    }
    sse.push(decoder.decode());
  }
  sse.end();
  return output;
}
