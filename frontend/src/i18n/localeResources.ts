import type { SupportedAppLanguage } from "./locale";

export type DeferredTranslationModule = "finance" | "novel" | "settings-details" | "mcp";
export type TranslationPart = "base" | DeferredTranslationModule;
export type Dictionary = Record<string, unknown>;
type Loader = () => Promise<{ default: Dictionary }>;

const loaders: Record<SupportedAppLanguage, Record<TranslationPart, Loader>> = {
  "zh-CN": { base: () => import("./locales/zh-CN/pack"), finance: () => import("./locales/zh-CN/finance.json"), novel: () => import("./locales/zh-CN/novel.json"), "settings-details": () => import("./locales/zh-CN/settings-details.json"), mcp: () => import("./locales/zh-CN/mcp.json") },
  "zh-TW": { base: () => import("./locales/zh-TW/pack"), finance: () => import("./locales/zh-TW/finance.json"), novel: () => import("./locales/zh-TW/novel.json"), "settings-details": () => import("./locales/zh-TW/settings-details.json"), mcp: () => import("./locales/zh-TW/mcp.json") },
  en: { base: () => import("./locales/en/pack"), finance: () => import("./locales/en/finance.json"), novel: () => import("./locales/en/novel.json"), "settings-details": () => import("./locales/en/settings-details.json"), mcp: () => import("./locales/en/mcp.json") },
  ja: { base: () => import("./locales/ja/pack"), finance: () => import("./locales/ja/finance.json"), novel: () => import("./locales/ja/novel.json"), "settings-details": () => import("./locales/ja/settings-details.json"), mcp: () => import("./locales/ja/mcp.json") },
  ko: { base: () => import("./locales/ko/pack"), finance: () => import("./locales/ko/finance.json"), novel: () => import("./locales/ko/novel.json"), "settings-details": () => import("./locales/ko/settings-details.json"), mcp: () => import("./locales/ko/mcp.json") },
};

/** Coalesce concurrent consumers; failed attempts are retryable. All packs are local build assets. */
export function createLocaleResourceCache(source: typeof loaders = loaders) {
  const promises = new Map<string, Promise<Dictionary>>();
  return (locale: SupportedAppLanguage, part: TranslationPart = "base"): Promise<Dictionary> => {
    const id = locale + "/" + part;
    const existing = promises.get(id);
    if (existing) return existing;
    const promise = source[locale][part]().then(module => module.default).catch(error => {
      promises.delete(id);
      throw error;
    });
    promises.set(id, promise);
    return promise;
  };
}

export const loadLocalePart = createLocaleResourceCache();
