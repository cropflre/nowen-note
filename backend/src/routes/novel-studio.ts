import { Hono } from "hono";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { getDb } from "../db/schema";
import { AppError } from "../lib/app-error";
import { prepareAiAction } from "../novel-studio/ai-actions";
import { invalidInput } from "../novel-studio/errors";
import {
  aiActionSchema,
  applyStateDiffSchema,
  contextPackSchema,
  createCharacterSchema,
  createForeshadowingSchema,
  createProjectSchema,
  createStyleAnchorSchema,
  foreshadowingStatusSchema,
  importIntoProjectSchema,
  importNewProjectSchema,
  lintSchema,
  parseInput,
  updateCharacterSchema,
  updateForeshadowingSchema,
  updateProjectSchema,
  updateStyleAnchorSchema,
} from "../novel-studio/schemas";
import { NovelStudioService } from "../novel-studio/service";
import { getPluginService } from "../plugins/pluginService";
import { callAIChat, callAIChatStream } from "../services/ai-client";
import { hasAIAuth } from "../services/ai-provider-config";
import { TOKEN_NOTEBOOK_SCOPE_HEADER, tokenNotebookScopeFromHeader } from "../services/apiTokenNotebookAccess";
import { isManualAIEnabled } from "../services/user-ai-settings";
import { resolveUserChatSettings } from "../services/user-chat-settings";

/**
 * 网文工坊：/api/novel-studio/*
 *
 * 个人空间的作品仅本人可见，工作区作品按成员角色与所绑笔记本的权限取较低者；
 * 看不见的一律 404，看得见但不能改的 403。
 * 章节正文与设定都是作者未发表的作品，本路由不写任何包含请求内容的日志。
 */
const novelStudio = new Hono();

novelStudio.use("*", async (c, next) => {
  if (!c.req.header("X-User-Id")) return c.json({ error: "Unauthorized", code: "UNAUTHORIZED" }, 401);
  if (!getPluginService().isNovelStudioEnabled()) {
    return c.json({
      error: "网文工坊插件尚未安装或未启用，请先在扩展中心安装并启用「网文工坊」插件",
      code: "NOVEL_STUDIO_PLUGIN_NOT_ENABLED",
    }, 409);
  }
  await next();
});

novelStudio.onError((error, c) => {
  if (!(error instanceof AppError)) throw error;
  return c.json({ error: error.message, code: error.code }, error.status as ContentfulStatusCode);
});

const userIdOf = (c: Context): string => c.req.header("X-User-Id") as string;
const service = (c: Context): NovelStudioService => new NovelStudioService(getDb(), userIdOf(c));
const notebookScope = (c: Context): string[] | undefined =>
  tokenNotebookScopeFromHeader(c.req.header(TOKEN_NOTEBOOK_SCOPE_HEADER));

async function readBody(c: Context): Promise<unknown> {
  const body: unknown = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalidInput("请求体必须是 JSON 对象");
  return body;
}

function chapterQuery(c: Context): number | null {
  const raw = c.req.query("chapter");
  if (!raw) return null;
  if (!/^[1-9]\d{0,4}$/.test(raw)) throw invalidInput("参数无效：chapter");
  return Number(raw);
}

/* ---- 作品 ---- */

novelStudio.get("/projects", (c) => c.json(service(c).listProjects({
  workspaceId: c.req.query("workspaceId"),
  noteId: c.req.query("noteId"),
  notebookScope: notebookScope(c),
})));

novelStudio.post("/projects", async (c) => {
  const input = parseInput(createProjectSchema, await readBody(c));
  return c.json(service(c).createProject({ workspaceId: c.req.query("workspaceId"), ...input }), 201);
});

novelStudio.post("/projects/import", async (c) => {
  const { bundle, ...target } = parseInput(importNewProjectSchema, await readBody(c));
  return c.json(service(c).importAsNewProject(bundle, { workspaceId: c.req.query("workspaceId"), ...target }), 201);
});

novelStudio.get("/projects/:id", (c) => c.json(service(c).getProject(c.req.param("id"), chapterQuery(c))));

novelStudio.put("/projects/:id", async (c) =>
  c.json(service(c).updateProject(c.req.param("id"), parseInput(updateProjectSchema, await readBody(c)))));

novelStudio.delete("/projects/:id", (c) => {
  service(c).deleteProject(c.req.param("id"));
  return c.json({ success: true });
});

novelStudio.get("/projects/:id/export", (c) => c.json(service(c).exportProject(c.req.param("id"))));

novelStudio.post("/projects/:id/import", async (c) => {
  const { bundle, mode } = parseInput(importIntoProjectSchema, await readBody(c));
  return c.json(service(c).importIntoProject(c.req.param("id"), bundle, mode));
});

/* ---- 角色卡 ---- */

novelStudio.post("/projects/:id/characters", async (c) =>
  c.json(service(c).createCharacter(c.req.param("id"), parseInput(createCharacterSchema, await readBody(c))), 201));

novelStudio.put("/projects/:id/characters/:itemId", async (c) =>
  c.json(service(c).updateCharacter(c.req.param("id"), c.req.param("itemId"), parseInput(updateCharacterSchema, await readBody(c)))));

novelStudio.delete("/projects/:id/characters/:itemId", (c) => {
  service(c).deleteCharacter(c.req.param("id"), c.req.param("itemId"));
  return c.json({ success: true });
});

/* ---- 伏笔 ---- */

novelStudio.post("/projects/:id/foreshadowings", async (c) =>
  c.json(service(c).createForeshadowing(c.req.param("id"), parseInput(createForeshadowingSchema, await readBody(c))), 201));

novelStudio.put("/projects/:id/foreshadowings/:itemId", async (c) =>
  c.json(service(c).updateForeshadowing(c.req.param("id"), c.req.param("itemId"), parseInput(updateForeshadowingSchema, await readBody(c)))));

novelStudio.post("/projects/:id/foreshadowings/:itemId/status", async (c) =>
  c.json(service(c).setForeshadowingStatus(c.req.param("id"), c.req.param("itemId"), parseInput(foreshadowingStatusSchema, await readBody(c)))));

novelStudio.delete("/projects/:id/foreshadowings/:itemId", (c) => {
  service(c).deleteForeshadowing(c.req.param("id"), c.req.param("itemId"));
  return c.json({ success: true });
});

/* ---- 文风锚点 ---- */

novelStudio.post("/projects/:id/style-anchors", async (c) =>
  c.json(service(c).createStyleAnchor(c.req.param("id"), parseInput(createStyleAnchorSchema, await readBody(c))), 201));

novelStudio.put("/projects/:id/style-anchors/:itemId", async (c) =>
  c.json(service(c).updateStyleAnchor(c.req.param("id"), c.req.param("itemId"), parseInput(updateStyleAnchorSchema, await readBody(c)))));

novelStudio.delete("/projects/:id/style-anchors/:itemId", (c) => {
  service(c).deleteStyleAnchor(c.req.param("id"), c.req.param("itemId"));
  return c.json({ success: true });
});

/* ---- 上下文包、质检、状态回写 ---- */

novelStudio.post("/projects/:id/context-pack", async (c) =>
  c.json(service(c).contextPack(c.req.param("id"), parseInput(contextPackSchema, await readBody(c)))));

novelStudio.post("/lint", async (c) =>
  c.json(service(c).lint(parseInput(lintSchema, await readBody(c)), notebookScope(c))));

novelStudio.post("/projects/:id/state-diff/apply", async (c) =>
  c.json(service(c).applyStateDiff(c.req.param("id"), parseInput(applyStateDiffSchema, await readBody(c)))));

/* ---- AI 写作（SSE） ---- */

novelStudio.post("/ai/stream", async (c) => {
  const userId = userIdOf(c);
  if (c.req.header("X-Auth-Mode") === "api-token") {
    return c.json({ error: "此操作仅限登录会话使用", code: "AGENT_SESSION_REQUIRED" }, 403);
  }
  if (process.env.NOWEN_AGENT_ENABLED === "false" || !isManualAIEnabled(userId)) {
    return c.json({ error: "AI 助手已关闭", code: "AGENT_DISABLED" }, 403);
  }
  const settings = resolveUserChatSettings(userId);
  if (!settings.ai_api_url || !hasAIAuth(settings)) {
    return c.json({ error: "未配置 AI 服务或 API Key", code: "AI_NOT_CONFIGURED" }, 400);
  }
  const { messages, options } = prepareAiAction(getDb(), userId, parseInput(aiActionSchema, await readBody(c)));

  return streamSSE(c, async (stream) => {
    const controller = new AbortController();
    stream.onAbort(() => controller.abort());
    const callOptions = { ...options, signal: controller.signal };
    const send = (text: string) => stream.writeSSE({ data: JSON.stringify({ t: text }), event: "message" });
    // 模型报错里可能回显提示词，只告诉用户结果，不写日志
    const fail = (message: string) => stream.writeSSE({ data: message, event: "error" });

    let hasContent = false;
    let interrupted = false;
    try {
      for await (const chunk of callAIChatStream(settings, messages, callOptions)) {
        hasContent = true;
        await send(chunk);
      }
    } catch {
      interrupted = hasContent || !!settings.localCli;
    }
    if (controller.signal.aborted) return;
    if (interrupted) {
      await fail("AI 输出中断，已收到的内容不完整，请重试");
    } else if (!hasContent) {
      try {
        const text = await callAIChat(settings, messages, callOptions);
        if (text) await send(text);
        else await fail("AI 没有返回内容，请重试或更换模型");
      } catch {
        if (controller.signal.aborted) return;
        await fail("AI 请求失败，请检查 AI 设置后重试");
      }
    }
    await stream.writeSSE({ data: "[DONE]", event: "done" });
  });
});

export default novelStudio;
