import { isAIProbeTimeout, parseOllamaOptions, storedOllamaOptions, type OllamaOptions } from "../services/ollama-options";
import { buildAIHeaders, hasAIAuth, maskAIHeaders, normalizeAIHeaders, redactAICredentials } from "../services/ai-provider-config";
import { aiOutboundFetch } from "../services/ai-outbound-fetch.js";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { getDb } from "../db/schema";
import { hasPermission, resolveNotePermission } from "../middleware/acl";
import { broadcastToUser } from "../services/realtime";
import { AI_SHORT_TASK_MAX_TOKENS, callAIChat, sanitizeError, type AISettings } from "../services/ai-client";
import { chatModelTypeError, nonChatModelKind } from "../services/ai-model-kind";
import {
  getUserAISetting,
  isManualAIEnabled,
  setGuardedUserAISettings,
  setUserAISettings,
} from "../services/user-ai-settings";

type MarkdownViewMode = "source" | "preview" | "split";
type RemoteImagePasteMode = "localize" | "ask" | "keep-remote";
type ReadingDensity = "cozy" | "compact";
type EditorFontSize = 0 | 14 | 16 | 18 | 20 | 22 | 24;

interface UserPreferences {
  noteTitleAsAppTitle: boolean;
  outlineDefaultOpen: boolean;
  lockOnOpen: boolean;
  showNotesInNotebookTree: boolean;
  readingDensity: ReadingDensity;
  editorFontSize: EditorFontSize;
  showNoteListUpdatedTime: boolean;
  enableNoteTabs: boolean;
  markdownDefaultViewMode: MarkdownViewMode;
  remoteImagePasteMode: RemoteImagePasteMode;
}

const DEFAULT_PREFS: UserPreferences = {
  noteTitleAsAppTitle: false,
  outlineDefaultOpen: false,
  lockOnOpen: false,
  showNotesInNotebookTree: false,
  readingDensity: "cozy",
  editorFontSize: 0,
  showNoteListUpdatedTime: true,
  enableNoteTabs: false,
  markdownDefaultViewMode: "source",
  remoteImagePasteMode: "localize",
};

const MAX_NOTE_ICON_CODE_POINTS = 32;
const MAX_NOTE_ICON_BATCH = 200;
let noteIconsDatabase: object | null = null;

function ensureNoteIconsTable(): void {
  const db = getDb();
  if (noteIconsDatabase === db) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS note_icons (
      noteId TEXT PRIMARY KEY,
      icon TEXT NOT NULL,
      updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (noteId) REFERENCES notes(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_note_icons_updatedAt ON note_icons(updatedAt);
  `);
  noteIconsDatabase = db;
}

function normalizeNoteIcon(input: unknown): string | null {
  if (input === null || input === undefined) return null;
  if (typeof input !== "string") throw new Error("icon must be a string or null");
  const icon = input.trim();
  if (!icon) return null;
  if (/[\r\n\t]/.test(icon) || Array.from(icon).length > MAX_NOTE_ICON_CODE_POINTS) {
    throw new Error(`icon must contain at most ${MAX_NOTE_ICON_CODE_POINTS} characters without line breaks`);
  }
  return icon;
}

function normalizeNoteIds(raw: string | undefined): string[] {
  if (!raw) return [];
  return Array.from(new Set(
    raw.split(",").map((item) => item.trim()).filter(Boolean),
  )).slice(0, MAX_NOTE_ICON_BATCH);
}

function normalizePrefs(input: unknown, base: UserPreferences = DEFAULT_PREFS): UserPreferences {
  const raw = input && typeof input === "object" ? input as Partial<UserPreferences> : {};
  return {
    noteTitleAsAppTitle: typeof raw.noteTitleAsAppTitle === "boolean" ? raw.noteTitleAsAppTitle : base.noteTitleAsAppTitle,
    outlineDefaultOpen: typeof raw.outlineDefaultOpen === "boolean" ? raw.outlineDefaultOpen : base.outlineDefaultOpen,
    lockOnOpen: typeof raw.lockOnOpen === "boolean" ? raw.lockOnOpen : base.lockOnOpen,
    showNotesInNotebookTree: typeof raw.showNotesInNotebookTree === "boolean" ? raw.showNotesInNotebookTree : base.showNotesInNotebookTree,
    readingDensity: raw.readingDensity === "compact" || raw.readingDensity === "cozy" ? raw.readingDensity : base.readingDensity,
    editorFontSize:
      raw.editorFontSize === 0 || raw.editorFontSize === 14 || raw.editorFontSize === 16 ||
      raw.editorFontSize === 18 || raw.editorFontSize === 20 || raw.editorFontSize === 22 ||
      raw.editorFontSize === 24
        ? raw.editorFontSize
        : base.editorFontSize,
    showNoteListUpdatedTime: typeof raw.showNoteListUpdatedTime === "boolean" ? raw.showNoteListUpdatedTime : base.showNoteListUpdatedTime,
    enableNoteTabs: typeof raw.enableNoteTabs === "boolean" ? raw.enableNoteTabs : base.enableNoteTabs,
    markdownDefaultViewMode:
      raw.markdownDefaultViewMode === "source" ||
      raw.markdownDefaultViewMode === "preview" ||
      raw.markdownDefaultViewMode === "split"
        ? raw.markdownDefaultViewMode
        : base.markdownDefaultViewMode,
    remoteImagePasteMode:
      raw.remoteImagePasteMode === "localize" ||
      raw.remoteImagePasteMode === "ask" ||
      raw.remoteImagePasteMode === "keep-remote"
        ? raw.remoteImagePasteMode
        : base.remoteImagePasteMode,
  };
}

function readStoredPreferences(userId: string): { prefs: UserPreferences; hasPreferences: boolean } {
  const row = getDb()
    .prepare("SELECT preferencesJson FROM user_preferences WHERE userId = ?")
    .get(userId) as { preferencesJson: string } | undefined;
  if (!row) return { prefs: DEFAULT_PREFS, hasPreferences: false };
  try {
    return { prefs: normalizePrefs(JSON.parse(row.preferencesJson)), hasPreferences: true };
  } catch {
    return { prefs: DEFAULT_PREFS, hasPreferences: true };
  }
}

// AI profiles are stored as user-scoped versioned JSON. Activating one mirrors
// its values to the same user's effective AI settings.
interface AIProfile {
  id: string;
  name: string;
  provider: string;
  apiUrl: string;
  apiKey: string;
  customHeaders: Record<string, string>;
  ollama?: OllamaOptions;
  model: string;
  createdAt: string;
  updatedAt: string;
}

const AI_PROFILES_KEY = "ai_profiles_v1";
const AI_ACTIVE_PROFILE_KEY = "ai_active_profile_id";
const MAX_AI_PROFILES = 30;

function normalizeProfile(input: unknown, base?: AIProfile, touchUpdatedAt = true): AIProfile {
  const raw = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const now = new Date().toISOString();
  const text = (value: unknown, fallback: string, max: number) =>
    typeof value === "string" ? value.trim().slice(0, max) : fallback;

  const apiUrl = text(raw.apiUrl, base?.apiUrl || "", 500).replace(/\/+$/, "");
  if (apiUrl) {
    const parsed = new URL(apiUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("AI API 地址必须使用 http 或 https");
    }
  }

  const provider = text(raw.provider, base?.provider || "openai", 40) || "openai";
  return {
    id: text(raw.id, base?.id || `ai-${randomUUID()}`, 100),
    name: text(raw.name, base?.name || "默认配置", 80) || "默认配置",
    provider,
    ...(provider === "ollama" ? { ollama: parseOllamaOptions(raw.ollama ?? base?.ollama ?? {}) } : {}),
    apiUrl,
    apiKey: text(raw.apiKey, base?.apiKey || "", 2000),
    customHeaders: normalizeAIHeaders(raw.customHeaders, base?.customHeaders),
    model: text(raw.model, base?.model || "", 200),
    createdAt: text(raw.createdAt, base?.createdAt || now, 64),
    updatedAt: touchUpdatedAt ? now : text(raw.updatedAt, base?.updatedAt || now, 64),
  };
}

function legacyProfile(userId: string): AIProfile {
  const enabled = isManualAIEnabled(userId);
  const readSetting = (key: string) => (enabled ? "" : getUserAISetting(userId, `ai_disabled_backup_${key}`))
    || getUserAISetting(userId, key);
  return normalizeProfile({
    name: "默认配置",
    provider: readSetting("ai_provider") || "openai",
    apiUrl: readSetting("ai_api_url") || "https://api.openai.com/v1",
    apiKey: readSetting("ai_api_key"),
    customHeaders: normalizeAIHeaders(readSetting("ai_custom_headers")),
    ollama: storedOllamaOptions(readSetting("ai_ollama_options")),
    model: readSetting("ai_model") || "gpt-4o-mini",
  });
}

function parseStoredProfiles(userId: string): AIProfile[] {
  const raw = getUserAISetting(userId, AI_PROFILES_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .slice(0, MAX_AI_PROFILES)
      .map((item) => {
        try { return normalizeProfile(item, item as AIProfile, false); } catch { return null; }
      })
      .filter((item): item is AIProfile => !!item);
  } catch {
    return [];
  }
}

function saveAIProfiles(userId: string, profiles: AIProfile[], activeProfileId: string): void {
  setUserAISettings(userId, [
    { key: AI_PROFILES_KEY, value: JSON.stringify(profiles) },
    { key: AI_ACTIVE_PROFILE_KEY, value: activeProfileId },
  ]);
}

function syncEffectiveAISettings(userId: string, profile: AIProfile): void {
  setUserAISettings(userId, [{ key: "ai_active_shared_profile_id", value: "" }]);
  setGuardedUserAISettings(userId, [
    { key: "ai_provider", value: profile.provider },
    { key: "ai_api_url", value: profile.apiUrl },
    { key: "ai_api_key", value: profile.apiKey },
    { key: "ai_custom_headers", value: JSON.stringify(profile.customHeaders) },
    { key: "ai_model", value: profile.model },
    { key: "ai_ollama_options", value: JSON.stringify(profile.ollama || {}) },
  ]);
}

export function ensureAIProfiles(userId: string, initialize = true): { profiles: AIProfile[]; activeProfileId: string } {
  let profiles = parseStoredProfiles(userId);
  let activeProfileId = getUserAISetting(userId, AI_ACTIVE_PROFILE_KEY);
  if (profiles.length === 0) {
    const legacy = legacyProfile(userId);
    const initial = initialize ? legacy : { ...legacy, id: "legacy-default", createdAt: "", updatedAt: "" };
    profiles = [initial];
    activeProfileId = initial.id;
    if (initialize) saveAIProfiles(userId, profiles, activeProfileId);
  }
  if (!profiles.some((profile) => profile.id === activeProfileId)) {
    activeProfileId = profiles[0].id;
    if (initialize) saveAIProfiles(userId, profiles, activeProfileId);
  }
  return { profiles, activeProfileId };
}

export function publicAIProfile(profile: AIProfile) {
  return {
    ...profile,
    apiKey: profile.apiKey ? `****${profile.apiKey.slice(-4)}` : "",
    apiKeySet: !!profile.apiKey,
    customHeaders: maskAIHeaders(profile.customHeaders),
  };
}

function resolveProfileKey(rawKey: unknown, currentKey: string): string {
  if (rawKey === undefined || typeof rawKey !== "string") return currentKey;
  if (rawKey.includes("****")) return currentKey;
  return rawKey.trim().slice(0, 2000);
}

function modelEndpoint(apiUrl: string): string {
  const base = apiUrl.replace(/\/+$/, "");
  return /\/models$/i.test(base) ? base : `${base}/models`;
}

function profileAISettings(profile: AIProfile): AISettings {
  return {
    ai_provider: profile.provider,
    ai_api_url: profile.apiUrl,
    ai_api_key: profile.apiKey,
    ai_custom_headers: JSON.stringify(profile.customHeaders),
    ai_model: profile.model,
    ai_ollama_options: JSON.stringify(profile.ollama || {}),
    ai_embedding_profile_id: "",
    ai_embedding_url: "",
    ai_embedding_key: "",
    ai_embedding_model: "",
  };
}

function profileConnectionFailure(error: unknown, profile: AIProfile): { code: string; error: string } {
  const reason = error as { message?: unknown; cause?: { code?: unknown; message?: unknown } };
  const detail = sanitizeError(redactAICredentials([
    reason?.message,
    reason?.cause?.code,
    reason?.cause?.message,
  ].filter(Boolean).join(" "), profile.apiKey, profile.customHeaders));
  const unreachable = /fetch failed|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|timeout|aborted/i.test(detail);
  if (!unreachable) {
    return { code: "AI_UPSTREAM_ERROR", error: detail || "AI 服务连接失败" };
  }

  let host = profile.apiUrl;
  try { host = new URL(profile.apiUrl).host; } catch { /* normalizeProfile 已验证 URL */ }
  const isLMStudio = profile.provider === "lmstudio" || /:1234(?:\/|$)/.test(profile.apiUrl);
  return {
    code: "AI_UPSTREAM_UNREACHABLE",
    error: isLMStudio
      ? `Nowen Note 服务端无法连接 LM Studio（${host}）。请在 LM Studio 开启 Serve on Local Network，并放行防火墙 1234 端口；如果 Nowen Note 部署在另一台设备，不能填写 localhost。`
      : `Nowen Note 服务端无法连接 AI 服务（${host}），请检查服务地址、监听网卡和防火墙。`,
  };
}

function extractModels(data: any): Array<{ id: string; name: string }> {
  const rows = Array.isArray(data)
    ? data
    : Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data?.models)
        ? data.models
        : [];
  const seen = new Set<string>();
  const models: Array<{ id: string; name: string }> = [];
  for (const row of rows) {
    const id = typeof row === "string" ? row : String(row?.id || row?.name || row?.model || "").trim();
    if (!id || seen.has(id)) continue;
    if (nonChatModelKind(id, row)) continue;
    seen.add(id);
    models.push({ id, name: String(row?.display_name || row?.displayName || row?.name || id) });
  }
  return models.sort((a, b) => a.name.localeCompare(b.name));
}

const app = new Hono();

const requireAIProfileUser = async (c: any, next: () => Promise<void>) => {
  if (!c.req.header("X-User-Id")) return c.json({ error: "Unauthorized" }, 401);
  await next();
};

app.use("/ai-profiles", requireAIProfileUser);
app.use("/ai-profiles/*", requireAIProfileUser);

app.get("/ai-profiles", (c) => {
  const userId = c.req.header("X-User-Id")!;
  const { profiles, activeProfileId } = ensureAIProfiles(userId);
  return c.json({ profiles: profiles.map(publicAIProfile), activeProfileId });
});

app.post("/ai-profiles", async (c) => {
  const userId = c.req.header("X-User-Id")!;
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const state = ensureAIProfiles(userId);
  if (state.profiles.length >= MAX_AI_PROFILES) {
    return c.json({ error: `最多保存 ${MAX_AI_PROFILES} 个 AI 配置` }, 400);
  }

  let profile: AIProfile;
  try {
    profile = normalizeProfile({ ...body, id: undefined });
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
  if (state.profiles.some((item) => item.id === profile.id)) {
    profile = { ...profile, id: `ai-${randomUUID()}` };
  }

  const profiles = [...state.profiles, profile];
  const activate = body.activate !== false;
  const nonChatKind = nonChatModelKind(profile.model);
  if (activate && nonChatKind) {
    return c.json({ error: chatModelTypeError(nonChatKind), code: "AI_MODEL_NOT_CHAT", modelKind: nonChatKind }, 400);
  }
  const activeProfileId = activate ? profile.id : state.activeProfileId;
  saveAIProfiles(userId, profiles, activeProfileId);
  if (activate) syncEffectiveAISettings(userId, profile);
  return c.json({ profile: publicAIProfile(profile), activeProfileId }, 201);
});

app.post("/ai-profiles/discover-models", async (c) => {
  const userId = c.req.header("X-User-Id")!;
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const state = ensureAIProfiles(userId);
  const stored = typeof body.profileId === "string"
    ? state.profiles.find((profile) => profile.id === body.profileId)
    : undefined;
  if (body.profileId && !stored) return c.json({ error: "AI 配置不存在", code: "AI_PROFILE_NOT_FOUND", models: [] }, 404);

  let profile: AIProfile;
  try {
    profile = normalizeProfile({
      ...stored,
      ...body,
      id: stored?.id,
      apiKey: resolveProfileKey(body.apiKey, stored?.apiKey || ""),
    }, stored, false);
  } catch (error) {
    return c.json({ error: (error as Error).message, models: [] }, 400);
  }

  if (!profile.apiUrl) return c.json({ error: "请先填写 AI API 地址", models: [] }, 400);
  if (!hasAIAuth(profileAISettings(profile))) {
    return c.json({ error: "请先填写 API Key", models: [] }, 400);
  }

  const headers = buildAIHeaders(profile.provider, profile.apiKey, profile.customHeaders);
  if (!headers.accept) headers.accept = "application/json";
  if (profile.provider === "gemini" && profile.apiKey && !headers["x-goog-api-key"]) headers["x-goog-api-key"] = profile.apiKey;

  const candidates = profile.provider === "ollama"
    ? [
        `${profile.apiUrl.replace(/\/+$/, "").replace(/\/v1$/i, "")}/api/tags`,
        modelEndpoint(profile.apiUrl),
      ]
    : [modelEndpoint(profile.apiUrl)];

  const failures: string[] = [];
  for (const endpoint of Array.from(new Set(candidates))) {
    try {
      const response = await aiOutboundFetch(endpoint, { headers, signal: AbortSignal.timeout(12_000), redirect: "error" });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        failures.push(`${response.status} ${sanitizeError(redactAICredentials(detail, profile.apiKey, profile.customHeaders)).slice(0, 160)}`.trim());
        continue;
      }
      const data = await response.json();
      const models = extractModels(data);
      const rows: any[] = Array.isArray(data)
        ? data
        : Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
      const filteredNonChatCount = rows.filter((row) => {
        const id = typeof row === "string" ? row : String(row?.id || row?.name || row?.model || "").trim();
        return id && nonChatModelKind(id, row);
      }).length;
      if (models.length > 0 || filteredNonChatCount > 0) {
        return c.json({ models, source: endpoint, filteredNonChatCount });
      }
      failures.push("接口返回成功，但没有可识别的模型列表");
    } catch (error) {
      failures.push(profileConnectionFailure(error, profile).error);
    }
  }

  return c.json({
    error: failures.filter(Boolean).join("；") || "无法获取模型列表",
    models: [],
  }, 502);
});

async function testAIProfile(c: any, userId: string, profile: AIProfile) {
  if (!profile.apiUrl) return c.json({ success: false, error: "请先填写 AI API 地址", code: "AI_API_URL_REQUIRED" }, 400);
  if (!profile.model) return c.json({ success: false, error: "请先选择或填写模型名称", code: "AI_MODEL_REQUIRED" }, 400);
  const modelKind = nonChatModelKind(profile.model);
  if (modelKind) {
    return c.json({
      success: false,
      error: chatModelTypeError(modelKind),
      code: "AI_MODEL_NOT_CHAT",
      modelKind,
      action: modelKind === "embedding" ? "embedding-settings" : null,
    }, 400);
  }
  if (!hasAIAuth(profileAISettings(profile))) {
    return c.json({ success: false, error: "请先填写 API Key", code: "AI_API_KEY_REQUIRED" }, 400);
  }

  try {
    const text = await callAIChat(profileAISettings(profile), [{ role: "user", content: "Hi" }], {
      max_tokens: AI_SHORT_TASK_MAX_TOKENS,
      timeout_ms: 15_000, connectionTest: true,
    });
    const runtimeEnabled = isManualAIEnabled(userId);
    return c.json({
      success: true,
      message: runtimeEnabled
        ? (text ? "连接成功" : "连接成功（模型未返回可展示文本）")
        : "连接成功；请开启顶部「手动 AI 配置」后使用 AI 助手",
      ...(text ? { preview: text.slice(0, 100) } : {}),
    });
  } catch (error) {
    if (isAIProbeTimeout(error)) {
      return c.json({ success: false, code: "AI_UPSTREAM_TIMEOUT", error: "AI 连接测试超时，请稍后重试" }, 504);
    }
    return c.json({ success: false, ...profileConnectionFailure(error, profile) }, 502);
  }
}

// Tests unsaved fields without changing the current profile or runtime settings.
app.post("/ai-profiles/test-draft", async (c) => {
  const userId = c.req.header("X-User-Id")!;
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const profileId = typeof body.profileId === "string" ? body.profileId.trim() : "";
  const stored = profileId
    ? ensureAIProfiles(userId).profiles.find((profile) => profile.id === profileId)
    : undefined;
  if (profileId && !stored) return c.json({ success: false, error: "AI 配置不存在", code: "AI_PROFILE_NOT_FOUND" }, 404);
  let profile: AIProfile;
  try {
    profile = normalizeProfile({
      ...stored,
      ...body,
      id: stored?.id,
      apiKey: resolveProfileKey(body.apiKey, stored?.apiKey || ""),
    }, stored, false);
  } catch (error) {
    return c.json({ success: false, error: (error as Error).message, code: "AI_PROFILE_INVALID" }, 400);
  }
  return testAIProfile(c, userId, profile);
});

app.post("/ai-profiles/:profileId/test", async (c) => {
  const userId = c.req.header("X-User-Id")!;
  const profileId = c.req.param("profileId");
  const profile = ensureAIProfiles(userId).profiles.find((item) => item.id === profileId);
  if (!profile) return c.json({ success: false, error: "AI 配置不存在", code: "AI_PROFILE_NOT_FOUND" }, 404);
  return testAIProfile(c, userId, profile);
});

app.put("/ai-profiles/:profileId/activate", (c) => {
  const userId = c.req.header("X-User-Id")!;
  const profileId = c.req.param("profileId");
  const state = ensureAIProfiles(userId);
  const profile = state.profiles.find((item) => item.id === profileId);
  if (!profile) return c.json({ error: "AI 配置不存在" }, 404);
  const modelKind = nonChatModelKind(profile.model);
  if (modelKind) {
    return c.json({ error: chatModelTypeError(modelKind), code: "AI_MODEL_NOT_CHAT", modelKind }, 400);
  }
  saveAIProfiles(userId, state.profiles, profile.id);
  syncEffectiveAISettings(userId, profile);
  return c.json({ profile: publicAIProfile(profile), activeProfileId: profile.id });
});

app.put("/ai-profiles/:profileId", async (c) => {
  const userId = c.req.header("X-User-Id")!;
  const profileId = c.req.param("profileId");
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const state = ensureAIProfiles(userId);
  const index = state.profiles.findIndex((item) => item.id === profileId);
  if (index < 0) return c.json({ error: "AI 配置不存在" }, 404);

  const current = state.profiles[index];
  let updated: AIProfile;
  try {
    updated = normalizeProfile({
      ...body,
      id: current.id,
      apiKey: resolveProfileKey(body.apiKey, current.apiKey),
    }, current);
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }

  const modelKind = nonChatModelKind(updated.model);
  if (state.activeProfileId === updated.id && modelKind) {
    return c.json({ error: chatModelTypeError(modelKind), code: "AI_MODEL_NOT_CHAT", modelKind }, 400);
  }
  const profiles = [...state.profiles];
  profiles[index] = updated;
  saveAIProfiles(userId, profiles, state.activeProfileId);
  if (state.activeProfileId === updated.id) syncEffectiveAISettings(userId, updated);
  return c.json({ profile: publicAIProfile(updated), activeProfileId: state.activeProfileId });
});

app.delete("/ai-profiles/:profileId", (c) => {
  const userId = c.req.header("X-User-Id")!;
  const profileId = c.req.param("profileId");
  const state = ensureAIProfiles(userId);
  if (state.profiles.length <= 1) return c.json({ error: "至少需要保留一个 AI 配置" }, 400);
  if (!state.profiles.some((item) => item.id === profileId)) {
    return c.json({ error: "AI 配置不存在" }, 404);
  }

  const profiles = state.profiles.filter((item) => item.id !== profileId);
  const activeProfileId = state.activeProfileId === profileId ? profiles[0].id : state.activeProfileId;
  saveAIProfiles(userId, profiles, activeProfileId);
  if (state.activeProfileId === profileId) syncEffectiveAISettings(userId, profiles[0]);
  return c.json({ success: true, activeProfileId });
});

app.get("/note-icons", (c) => {
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  const requestedIds = normalizeNoteIds(c.req.query("ids"));
  if (requestedIds.length === 0) return c.json({ icons: {} });
  const readableIds = requestedIds.filter((noteId) => {
    const { permission } = resolveNotePermission(noteId, userId);
    return hasPermission(permission, "read");
  });
  if (readableIds.length === 0) return c.json({ icons: {} });

  ensureNoteIconsTable();
  const placeholders = readableIds.map(() => "?").join(",");
  const rows = getDb()
    .prepare(`SELECT noteId, icon FROM note_icons WHERE noteId IN (${placeholders})`)
    .all(...readableIds) as Array<{ noteId: string; icon: string }>;
  return c.json({ icons: Object.fromEntries(rows.map((row) => [row.noteId, row.icon])) });
});

app.get("/note-icons/:noteId", (c) => {
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  const noteId = c.req.param("noteId");
  const { permission } = resolveNotePermission(noteId, userId);
  if (!hasPermission(permission, "read")) {
    return c.json({ error: "Note not found or forbidden", code: "NOT_FOUND" }, 404);
  }

  ensureNoteIconsTable();
  const row = getDb()
    .prepare("SELECT icon, updatedAt FROM note_icons WHERE noteId = ?")
    .get(noteId) as { icon: string; updatedAt: string } | undefined;
  return c.json({ noteId, icon: row?.icon ?? null, updatedAt: row?.updatedAt ?? null });
});

app.put("/note-icons/:noteId", async (c) => {
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  const noteId = c.req.param("noteId");
  const { permission } = resolveNotePermission(noteId, userId);
  if (!hasPermission(permission, "write")) {
    return c.json({ error: "权限不足", code: "FORBIDDEN" }, 403);
  }

  const note = getDb()
    .prepare("SELECT id, isLocked FROM notes WHERE id = ?")
    .get(noteId) as { id: string; isLocked: number } | undefined;
  if (!note) return c.json({ error: "Note not found", code: "NOT_FOUND" }, 404);
  if (note.isLocked === 1) return c.json({ error: "Note is locked", code: "NOTE_LOCKED" }, 403);

  const body = await c.req.json().catch(() => ({}));
  let icon: string | null;
  try {
    icon = normalizeNoteIcon((body as { icon?: unknown }).icon);
  } catch (error) {
    return c.json({ error: (error as Error).message, code: "INVALID_NOTE_ICON" }, 400);
  }

  ensureNoteIconsTable();
  if (icon === null) {
    getDb().prepare("DELETE FROM note_icons WHERE noteId = ?").run(noteId);
  } else {
    getDb().prepare(`
      INSERT INTO note_icons (noteId, icon, updatedAt)
      VALUES (?, ?, datetime('now'))
      ON CONFLICT(noteId) DO UPDATE SET icon = excluded.icon, updatedAt = datetime('now')
    `).run(noteId, icon);
  }

  const result = getDb()
    .prepare("SELECT updatedAt FROM note_icons WHERE noteId = ?")
    .get(noteId) as { updatedAt: string } | undefined;
  try {
    broadcastToUser(userId, {
      type: "note:list-updated" as any,
      note: { id: noteId, icon },
      actorUserId: userId,
      actorConnectionId: c.req.header("X-Connection-Id") || null,
    } as any);
  } catch (error) {
    console.warn("[note-icons] broadcast failed:", error);
  }
  return c.json({ noteId, icon, updatedAt: result?.updatedAt ?? null });
});

app.get("/", (c) => {
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  const { prefs, hasPreferences } = readStoredPreferences(userId);
  return c.json({ ...prefs, hasPreferences });
});

app.put("/", async (c) => {
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  const body = await c.req.json().catch(() => ({}));
  const current = readStoredPreferences(userId).prefs;
  const next = normalizePrefs(body, current);
  getDb().prepare(`
    INSERT INTO user_preferences (userId, preferencesJson, updatedAt)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(userId) DO UPDATE SET preferencesJson = excluded.preferencesJson, updatedAt = datetime('now')
  `).run(userId, JSON.stringify(next));
  return c.json({ ...next, hasPreferences: true });
});

export default app;
