import { parseSseChunks, extractContentChunks } from "./aiStream";
import { request, getToken } from "./client";
import { fetch, getBaseUrl, getCurrentWorkspace } from "./connection";

export const aiApi = {
  // AI
  getAISettings: () =>
    request<{ localCli?: { provider: string; model: string }; ai_provider: string; ai_api_url: string; ai_api_key: string; ai_api_key_set: boolean; ai_model: string }>("/ai/settings"),
  updateAISettings: (data: { ai_provider?: string; ai_api_url?: string; ai_api_key?: string; ai_model?: string }) =>
    request<{ ai_provider: string; ai_api_url: string; ai_api_key: string; ai_api_key_set: boolean; ai_model: string }>("/ai/settings", {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  testAIConnection: () =>
    request<{ success: boolean; message?: string; error?: string }>("/ai/test", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  getAIModels: () =>
    request<{ models: { id: string; name: string }[] }>("/ai/models"),
  aiChat: async (
    action: string,
    text: string,
    context?: string,
    onChunk?: (chunk: string) => void,
    customPrompt?: string,
    signal?: AbortSignal,
  ): Promise<string> => {
    const token = getToken();
    const res = await fetch(`${getBaseUrl()}/ai/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ action, text, context, ...(customPrompt ? { customPrompt } : {}) }),
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `AI 请求失败: ${res.status}`);
    }

    let result = "";
    const emit = (chunks: string[]) => {
      for (const c of chunks) {
        if (!c) continue;
        result += c;
        onChunk?.(c);
      }
    };

    // 部分 Android WebView 不支持 res.body 流（返回 null）。这种情况下退化为
    // "等响应结束、整段拿到 text 再按 SSE 协议解析一次"——失去打字机效果，
    // 但至少不会把 {"t":...}{"t":...} 原样喂给用户看。
    if (!res.body || typeof res.body.getReader !== "function") {
      const fullText = await res.text();
      const { events } = parseSseChunks(fullText + "\n\n");
      for (const data of events) {
        if (data === "[DONE]") break;
        emit(extractContentChunks(data));
      }
      return result;
    }

    // 流式路径：用 parseSseChunks 切事件，再用 extractContentChunks 兜底解析
    // "多对象合并到一个 data 行"的 Android WebView 退化情况（见 splitConcatenatedJson 注释）。
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let done = false;
    while (!done) {
      const r = await reader.read();
      done = r.done;
      if (r.value) buffer += decoder.decode(r.value, { stream: true });
      const parsed = parseSseChunks(buffer);
      buffer = parsed.rest;
      for (const data of parsed.events) {
        if (data === "[DONE]") { done = true; break; }
        emit(extractContentChunks(data));
      }
    }
    // 收尾：buffer 里可能残留一帧（流结束时未必有 \n\n），强制再走一遍解析
    if (buffer.trim()) {
      const tail = parseSseChunks(buffer + "\n\n");
      for (const data of tail.events) {
        if (data === "[DONE]") break;
        emit(extractContentChunks(data));
      }
    }
    return result;
  },

  aiAsk: async (
    question: string,
    history?: { role: string; content: string }[],
    onChunk?: (chunk: string) => void,
    onReferences?: (refs: {
      id: string;
      title: string;
      // v8：附件命中时后端会把 kind='attachment' + attachmentId/filename 一起发。
      // 老后端没有这些字段，这里标为可选保持前后向兼容。
      kind?: "note" | "attachment";
      attachmentId?: string;
      attachmentFilename?: string;
    }[]) => void,
    options?: { notebookId?: string; includeChildren?: boolean }
  ): Promise<string> => {
    const token = getToken();
    // v7 RAG 隔离：把当前 scope 透传给后端
    //   personal → 不带 ?workspaceId（后端按 workspaceId IS NULL 走个人空间）
    //   <uuid>   → 带 ?workspaceId=<uuid>（后端校验成员身份后按工作区检索）
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    const res = await fetch(`${getBaseUrl()}/ai/ask${qs}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ question, history, notebookId: options?.notebookId, includeChildren: options?.includeChildren }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `AI 请求失败: ${res.status}`);
    }

    let result = "";
    const handleArray = (arr: any[]) => {
      // 后端在内容流里夹一条数组 = 参考笔记列表 [{id,title},...]
      if (arr.length > 0 && arr[0]?.id && arr[0]?.title) {
        onReferences?.(arr);
      }
    };
    const emit = (chunks: string[]) => {
      for (const c of chunks) {
        if (!c) continue;
        result += c;
        onChunk?.(c);
      }
    };

    if (!res.body || typeof res.body.getReader !== "function") {
      const fullText = await res.text();
      const { events } = parseSseChunks(fullText + "\n\n");
      for (const data of events) {
        if (data === "[DONE]") break;
        emit(extractContentChunks(data, handleArray));
      }
      return result;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let done = false;
    while (!done) {
      const r = await reader.read();
      done = r.done;
      if (r.value) buffer += decoder.decode(r.value, { stream: true });
      const parsed = parseSseChunks(buffer);
      buffer = parsed.rest;
      for (const data of parsed.events) {
        if (data === "[DONE]") { done = true; break; }
        emit(extractContentChunks(data, handleArray));
      }
    }
    if (buffer.trim()) {
      const tail = parseSseChunks(buffer + "\n\n");
      for (const data of tail.events) {
        if (data === "[DONE]") break;
        emit(extractContentChunks(data, handleArray));
      }
    }
    return result;
  },

  getKnowledgeStats: async (): Promise<{
    noteCount: number;
    ftsCount: number;
    notebookCount: number;
    tagCount: number;
    recentTopics: string[];
    indexed: boolean;
  }> => {
    const token = getToken();
    // v7：按当前 scope 拉统计；个人空间不带 workspaceId
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    const res = await fetch(`${getBaseUrl()}/ai/knowledge-stats${qs}`, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!res.ok) throw new Error("获取知识库统计失败");
    return res.json();
  },

  // AI 聊天记录：跨会话持久化到后端（v10 起支持多会话）
  notebookSummary: async (notebookId: string, includeChildren = true): Promise<{ summary: string; noteCount: number }> => {
    const token = getToken();
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    const res = await fetch(`${getBaseUrl()}/ai/notebook-summary${qs}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ notebookId, includeChildren }),
    });
    if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || `请求失败: ${res.status}`); }
    return res.json();
  },
  notebookMermaid: async (notebookId: string, includeChildren = true, diagramType: "mindmap" | "flowchart" = "mindmap"): Promise<{ mermaid: string; diagramType: string; noteCount: number }> => {
    const token = getToken();
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    const res = await fetch(`${getBaseUrl()}/ai/notebook-mermaid${qs}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ notebookId, includeChildren, diagramType }),
    });
    if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || `请求失败: ${res.status}`); }
    return res.json();
  },
  fixMermaid: async (source: string, error: string): Promise<{ source: string }> => {
    const token = getToken();
    const res = await fetch(`${getBaseUrl()}/ai/fix-mermaid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ source, error }),
    });
    if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || `请求失败: ${res.status}`); }
    return res.json();
  },

  // 这些方法失败时抛错由调用方决定如何容错（通常面板加载失败就退回空列表即可）。
  getAiChatHistory: async (
    limit = 100,
    conversationId?: string,
  ): Promise<{
    messages: {
      id: string;
      role: "user" | "assistant";
      content: string;
      references?: {
        id: string;
        title: string;
        kind?: "note" | "attachment";
        attachmentId?: string;
        attachmentFilename?: string;
      }[];
      createdAt: string;
    }[];
    conversationId: string | null;
  }> => {
    const token = getToken();
    const params = new URLSearchParams();
    params.set("limit", String(limit));
    if (conversationId) params.set("conversationId", conversationId);
    const res = await fetch(`${getBaseUrl()}/ai/chat-history?${params.toString()}`, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!res.ok) throw new Error("加载聊天记录失败");
    return res.json();
  },

  appendAiChatHistory: async (msg: {
    id?: string;
    conversationId?: string;
    role: "user" | "assistant";
    content: string;
    references?: {
      id: string;
      title: string;
      kind?: "note" | "attachment";
      attachmentId?: string;
      attachmentFilename?: string;
    }[];
  }): Promise<{ ok: boolean; id?: string; createdAt?: string; skipped?: boolean; conversationId?: string }> => {
    const token = getToken();
    const res = await fetch(`${getBaseUrl()}/ai/chat-history`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(msg),
    });
    if (!res.ok) throw new Error("保存聊天记录失败");
    return res.json();
  },

  clearAiChatHistory: async (conversationId?: string): Promise<{ ok: boolean; deleted: number }> => {
    const token = getToken();
    const params = new URLSearchParams();
    if (conversationId) params.set("conversationId", conversationId);
    const qs = params.toString();
    const res = await fetch(`${getBaseUrl()}/ai/chat-history${qs ? `?${qs}` : ""}`, {
      method: "DELETE",
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!res.ok) throw new Error("清空聊天记录失败");
    return res.json();
  },

  // ========== AI 会话（多对话）==========
  // 约定：一个会话就是一个"话题"，可改名、可删除。消息通过 conversationId 挂到会话。
  // 列表失败由组件自行兜底（退化到"空列表 + 创建默认会话"即可）。
  aiConversations: {
    list: () =>
      request<{
        conversations: {
          id: string;
          title: string;
          archived: boolean;
          createdAt: string;
          updatedAt: string;
          messageCount: number;
          lastMessage: string | null;
          lastRole: string | null;
        }[];
      }>("/ai/conversations"),
    create: (data?: { title?: string }) =>
      request<{
        conversation: {
          id: string;
          title: string;
          archived: boolean;
          createdAt: string;
          updatedAt: string;
          messageCount: number;
          lastMessage: string | null;
          lastRole: string | null;
        };
      }>("/ai/conversations", {
        method: "POST",
        body: JSON.stringify(data || {}),
      }),
    update: (id: string, data: { title?: string; archived?: boolean }) =>
      request<{ ok: boolean }>(`/ai/conversations/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    remove: (id: string) =>
      request<{ ok: boolean }>(`/ai/conversations/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
  },

  // ========== AI 自定义指令模板（P2）==========
  // 与写作助手的"自定义指令"配合：列出 / 创建 / 更新 / 删除 / 点击计数。
  // 所有失败情况都抛 Error，调用方自行 toast；列表失败退化为空数组由组件容错。
  aiPrompts: {
    list: () =>
      request<{
        items: {
          id: string;
          name: string;
          prompt: string;
          usageCount: number;
          lastUsedAt: string | null;
          createdAt: string;
          updatedAt: string;
        }[];
      }>("/ai/prompts"),
    create: (data: { name: string; prompt: string }) =>
      request<{
        id: string;
        name: string;
        prompt: string;
        usageCount: number;
        lastUsedAt: string | null;
        createdAt: string;
        updatedAt: string;
      }>("/ai/prompts", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    update: (id: string, data: { name: string; prompt: string }) =>
      request<{
        id: string;
        name: string;
        prompt: string;
        usageCount: number;
        lastUsedAt: string | null;
        createdAt: string;
        updatedAt: string;
      }>(`/ai/prompts/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(data),
      }),
    remove: (id: string) =>
      request<{ ok: boolean }>(`/ai/prompts/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    touch: (id: string) =>
      request<{ ok: boolean }>(`/ai/prompts/${encodeURIComponent(id)}/touch`, {
        method: "POST",
      }),
  },

  // ========== AI 自动归类（P3）==========
  // 让 AI 根据笔记内容推荐目标笔记本；返回最多 3 条建议按 confidence 降序。
  // 前端拿到建议后可直接用 api.updateNote 移动，或让用户确认后再移动。
  // workspaceId 自动从当前 scope 注入（个人空间不带，沿用其他 AI 端点约定）。
  aiClassify: (params: { noteId?: string; title?: string; content?: string }) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<{
      suggestions: {
        notebookId: string;
        notebookName: string;
        path: string;
        confidence: number;
        reason: string;
      }[];
      currentNotebookId?: string | null;
    }>(`/ai/classify${qs}`, {
      method: "POST",
      body: JSON.stringify({
        noteId: params.noteId,
        title: params.title,
        content: params.content,
      }),
    });
  },



  // ③ 文档智能解析
  parseDocument: async (
    file: File,
    options?: { notebookId?: string; formatMode?: "markdown" | "note" }
  ): Promise<{
    success: boolean;
    markdown: string;
    fileName?: string;
    noteId?: string;
    saved?: boolean;
    error?: string;
  }> => {
    const token = getToken();
    const form = new FormData();
    form.append("file", file);
    if (options?.notebookId) form.append("notebookId", options.notebookId);
    if (options?.formatMode) form.append("formatMode", options.formatMode);
    const res = await fetch(`${getBaseUrl()}/ai/parse-document`, {
      method: "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `解析失败: ${res.status}`);
    }
    return res.json();
  },

  // ⑤ 批量 Markdown 格式化
  batchFormatNotes: async (noteIds: string[]): Promise<{
    total: number;
    success: number;
    failed: number;
    results: { id: string; title: string; success: boolean; error?: string }[];
  }> => {
    return request("/ai/batch-format", {
      method: "POST",
      body: JSON.stringify({ noteIds }),
    });
  },

  // ⑥ 知识库文档导入
  importToKnowledge: async (
    files: File[],
    notebookId?: string
  ): Promise<{
    total: number;
    success: number;
    failed: number;
    notebookId: string;
    results: { fileName: string; success: boolean; noteId?: string; error?: string }[];
  }> => {
    const token = getToken();
    const form = new FormData();
    for (const file of files) {
      form.append("files", file);
    }
    if (notebookId) form.append("notebookId", notebookId);
    // v7：与 getKnowledgeStats 一致——按当前 scope 上传；
    // 个人空间不带 workspaceId，工作区把当前 workspaceId 透传给后端，
    // 后端会把笔记/笔记本写到对应 scope，避免落到个人空间。
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    const res = await fetch(`${getBaseUrl()}/ai/import-to-knowledge${qs}`, {
      method: "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `导入失败: ${res.status}`);
    }
    return res.json();
  },
};
