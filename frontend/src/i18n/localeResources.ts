import type { SupportedAppLanguage } from "./locale";

export type DeferredTranslationModule = "finance" | "novel" | "settings-details" | "mcp";
/** "share" is the small generated subset a visitor's share page starts with; "base" contains all of it. */
export type TranslationPart = "base" | "share" | DeferredTranslationModule;
export type Dictionary = Record<string, unknown>;
type Loader = () => Promise<{ default: Dictionary }>;

const loaders: Record<SupportedAppLanguage, Record<TranslationPart, Loader>> = {
  "zh-CN": { base: () => import("./locales/zh-CN/pack"), share: () => import("./locales/zh-CN/share.json"), finance: () => import("./locales/zh-CN/finance.json"), novel: () => import("./locales/zh-CN/novel.json"), "settings-details": () => import("./locales/zh-CN/settings-details.json"), mcp: () => import("./locales/zh-CN/mcp.json") },
  "zh-TW": { base: () => import("./locales/zh-TW/pack"), share: () => import("./locales/zh-TW/share.json"), finance: () => import("./locales/zh-TW/finance.json"), novel: () => import("./locales/zh-TW/novel.json"), "settings-details": () => import("./locales/zh-TW/settings-details.json"), mcp: () => import("./locales/zh-TW/mcp.json") },
  en: { base: () => import("./locales/en/pack"), share: () => import("./locales/en/share.json"), finance: () => import("./locales/en/finance.json"), novel: () => import("./locales/en/novel.json"), "settings-details": () => import("./locales/en/settings-details.json"), mcp: () => import("./locales/en/mcp.json") },
  ja: { base: () => import("./locales/ja/pack"), share: () => import("./locales/ja/share.json"), finance: () => import("./locales/ja/finance.json"), novel: () => import("./locales/ja/novel.json"), "settings-details": () => import("./locales/ja/settings-details.json"), mcp: () => import("./locales/ja/mcp.json") },
  ko: { base: () => import("./locales/ko/pack"), share: () => import("./locales/ko/share.json"), finance: () => import("./locales/ko/finance.json"), novel: () => import("./locales/ko/novel.json"), "settings-details": () => import("./locales/ko/settings-details.json"), mcp: () => import("./locales/ko/mcp.json") },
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
