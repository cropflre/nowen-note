import JSZip from "jszip";
import { getDb } from "../db/schema.js";
import type { PluginManifestV2Executable } from "./types.js";

export const NOVEL_STUDIO_PLUGIN_ID = "nowenlab.novel-studio";

export interface BundledOfficialPluginDefinition {
  id: string;
  manifest: PluginManifestV2Executable;
  source: string;
  hasData?: () => boolean;
  purgeData?: () => void;
}

export function hasNovelStudioData(): boolean {
  const db = getDb();
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='novel_projects'").get();
  if (!table) return false;
  return Boolean(db.prepare("SELECT 1 FROM novel_projects LIMIT 1").get());
}

export function purgeNovelStudioData(): void {
  const db = getDb();
  for (const table of ["novel_style_anchors", "novel_foreshadowings", "novel_characters", "novel_projects"]) {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
    if (exists) db.prepare(`DELETE FROM ${table}`).run();
  }
}

const novelStudioManifest: PluginManifestV2Executable = {
  id: NOVEL_STUDIO_PLUGIN_ID,
  name: "网文工坊",
  description: "长篇小说与网文创作工作台：作品设定集、角色卡、伏笔台账、风格锚点、去 AI 味质检、AI 流式续写改写与 MCP 写作工具集成。",
  version: "1.0.0",
  apiVersion: 2,
  publisher: "nowenlab",
  engines: { nowen: ">=1.6.0 <2.0.0" },
  categories: ["editor", "ai"],
  keywords: ["网文", "小说", "写作", "去AI味", "设定集", "伏笔", "novel", "writing"],
  repository: "https://github.com/cropflre/nowen-note",
  license: "AGPL-3.0",
  runtime: "sandbox-js",
  main: "index.js",
  uiPlatform: ["web", "desktop", "android", "ios"],
  permissions: [
    "notes:read",
    "notes:write",
    "notebooks:read",
    "notebooks:write",
    "tags:read",
    "tags:write",
    "attachments:read",
    "attachments:write",
    "plugin-storage:read",
    "plugin-storage:write",
    "external:fetch",
    "secrets:use",
    "ai:invoke",
    "editor:write",
  ],
  permissionConfig: {
    allowAnyHost: true,
    allowLocalHttp: true,
  },
  actions: [
    {
      id: "studio-info",
      name: "查看网文工坊状态",
      description: "返回网文工坊插件版本与开放的编辑器/AI/MCP 能力摘要",
      execution: "interactive",
      input: {},
    },
    {
      id: "ai-polish",
      name: "去 AI 味润色段落",
      description: "调用当前用户已配置的 AI 模型，去除翻译腔与总结式 AI 表达",
      execution: "interactive",
      input: {
        text: { type: "string", required: true, description: "待润色的章节段落" },
      },
    },
  ],
  contributes: {
    settings: [],
  },
};

const novelStudioSource = `globalThis.__nowenPluginModule = {
  actions: {
    "studio-info": () => ({
      pluginId: "${NOVEL_STUDIO_PLUGIN_ID}",
      version: "1.0.0",
      capabilities: ["editor-sidebar", "novel-bible", "lint", "ai-stream", "mcp-tools"],
    }),
    "ai-polish": async ({ input, nowen }) => {
      const text = String((input && input.text) || "").trim();
      if (!text) throw new Error("请提供待润色的文本");
      const result = await nowen.ai.chat({
        messages: [
          {
            role: "system",
            content: "你是资深中文网文编辑。请在不改变剧情事实和人物口吻的前提下，改写用户段落，消除刻板的 AI 过渡词、抽象总结和翻译腔，直接输出改写后的正文。",
          },
          { role: "user", content: text },
        ],
        temperature: 0.7,
        maxTokens: 2000,
      });
      return { text: result.text };
    },
  },
};
`;

export const BUNDLED_OFFICIAL_PLUGINS: readonly BundledOfficialPluginDefinition[] = [
  {
    id: NOVEL_STUDIO_PLUGIN_ID,
    manifest: novelStudioManifest,
    source: novelStudioSource,
    hasData: hasNovelStudioData,
    purgeData: purgeNovelStudioData,
  },
];

export function getBundledOfficialPlugin(pluginId: string): BundledOfficialPluginDefinition | undefined {
  return BUNDLED_OFFICIAL_PLUGINS.find((item) => item.id === pluginId);
}

export async function buildBundledPluginPackage(pluginId: string): Promise<Buffer> {
  const definition = getBundledOfficialPlugin(pluginId);
  if (!definition) {
    throw Object.assign(new Error("内置官方插件不存在"), { code: "PLUGIN_NOT_FOUND" });
  }
  const zip = new JSZip();
  zip.file("manifest.json", JSON.stringify(definition.manifest, null, 2));
  zip.file(definition.manifest.main, definition.source);
  return zip.generateAsync({ type: "nodebuffer" });
}
