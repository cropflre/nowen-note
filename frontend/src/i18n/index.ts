import i18n, { type Resource, type InitOptions } from "i18next";
import { initReactI18next } from "react-i18next";
import {
  appLanguages, detectRuntimeLanguage, normalizeAppLanguage, syncDocumentLanguage,
  type SupportedAppLanguage,
} from "./locale";
import { installLegacySettingsI18nBridge } from "./legacySettingsI18nBridge";
import { loadLocalePart, type DeferredTranslationModule, type Dictionary, type TranslationPart } from "./localeResources";
import { testResources } from "./testResources";
import { currentShareToken } from "@/lib/publicShareRoute";

const testing = import.meta.env.MODE === "test";
const activeFeatures = new Set<DeferredTranslationModule>();
const loaded = new Set<string>();
let switchRequest = 0;

function notifyDesktopLanguage(language: SupportedAppLanguage) {
  try {
    if (typeof window === "undefined") return;
    const desktop = (window as unknown as {
      nowenDesktop?: { setLanguage?: (lang: SupportedAppLanguage) => void };
    }).nowenDesktop;
    desktop?.setLanguage?.(language);
  } catch { /* desktop bridge optional */ }
}

function applyLanguage(language: string) {
  notifyDesktopLanguage(syncDocumentLanguage(language));
}

const options: InitOptions = {
  supportedLngs: Object.keys(appLanguages),
  load: "currentOnly",
  fallbackLng: "en",
  interpolation: { escapeValue: false },
  initImmediate: false,
};
i18n.use(initReactI18next);
i18n.on("languageChanged", applyLanguage);

async function initialResources(): Promise<void> {
  // Every dictionary has the same keys (i18n:check enforces it), so the active one is enough to
  // start. English joins later as the safety net; see warmOfflineLanguagePacks.
  const part = currentShareToken() ? "share" : "base";
  let locale = detectRuntimeLanguage();
  let translation: Dictionary;
  try {
    translation = await loadLocalePart(locale, part);
  } catch (error) {
    if (locale === "en") throw error;
    // An unavailable new web chunk must never strand the user or overwrite their choice.
    console.warn("[i18n] initial language unavailable; using English", error);
    locale = "en";
    translation = await loadLocalePart(locale, part);
  }
  loaded.add(`${locale}/${part}`);
  const resources: Resource = { [locale]: { translation } };
  await i18n.init({ ...options, lng: locale, resources });
  installLegacySettingsI18nBridge(i18n);
}

// Testing retains the synchronous five-language fixture contract; production waits for
// only the active locale before evaluating application UI modules.
export const appI18nReady = testing
  ? i18n.init({ ...options, lng: detectRuntimeLanguage(), resources: testResources }).then(() => { installLegacySettingsI18nBridge(i18n); })
  : initialResources();

async function installPart(language: SupportedAppLanguage, part: TranslationPart) {
  if (testing) return;
  const id = language + "/" + part;
  if (loaded.has(id)) return;
  const resource = await loadLocalePart(language, part);
  if (loaded.has(id)) return;
  i18n.addResourceBundle(language, "translation", resource, true, true);
  loaded.add(id);
}

async function installActiveFeatures(language: SupportedAppLanguage) {
  // A feature may be opened while a locale is loading. Recheck after each await.
  let count: number;
  do {
    count = activeFeatures.size;
    await Promise.all([...activeFeatures].map(part => installPart(language, part)));
  } while (count !== activeFeatures.size);
}

/** Atomically change the visible locale after dictionaries are available; last request wins. */
export async function changeAppLanguage(language: string, persist = false): Promise<boolean> {
  const request = ++switchRequest;
  const target = normalizeAppLanguage(language);
  await appI18nReady;
  await installPart(target, "base");
  await installActiveFeatures(target);
  if (request !== switchRequest) return false;
  await i18n.changeLanguage(target);
  if (request !== switchRequest) return false;
  if (persist) {
    try { localStorage.setItem("i18nextLng", target); } catch { /* private/disabled storage */ }
  }
  return true;
}

/** A share page needs this before it opens an editor; everywhere else the texts are already there. */
export async function ensureBaseTranslations(): Promise<void> {
  await appI18nReady;
  await installPart(normalizeAppLanguage(i18n.resolvedLanguage || i18n.language), "base");
}

/** Open only after the active feature translations are ready. */
export async function ensureTranslationModule(part: DeferredTranslationModule): Promise<void> {
  await appI18nReady;
  const previouslyActive = activeFeatures.has(part);
  activeFeatures.add(part);
  try {
    let target: SupportedAppLanguage;
    do {
      target = normalizeAppLanguage(i18n.resolvedLanguage || i18n.language);
      await installPart(target, part);
    } while (target !== normalizeAppLanguage(i18n.resolvedLanguage || i18n.language));
  } catch (error) {
    if (!previouslyActive) activeFeatures.delete(part);
    throw error;
  }
}

/**
 * Well after interactive startup, add English to the store as the fallback for a key the active
 * language lacks. Normal web use then also warms the other packs, so a later offline switch in
 * this session works; native installations already bundle all files locally. No other inactive
 * locale enters i18next's store. Respect data-saving connections.
 */
export function warmOfflineLanguagePacks(): void {
  if (testing || typeof window === "undefined") return;
  const host = window as Window & { nowenDesktop?: unknown; Capacitor?: { isNativePlatform?: () => boolean }; requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number };
  const bundled = Boolean(host.nowenDesktop || host.Capacitor?.isNativePlatform?.());
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (!bundled && (connection?.saveData || /^(slow-2g|2g)$/.test(connection?.effectiveType || ""))) return;
  const schedule = (callback: () => void) => {
    if (host.requestIdleCallback) host.requestIdleCallback(callback, { timeout: 5000 });
    else window.setTimeout(callback, 1000);
  };
  const installFallback = () => installPart("en", "base").catch(() => undefined);
  if (bundled) {
    window.setTimeout(() => schedule(() => { void installFallback(); }), 15000);
    return;
  }
  const queue: Array<[SupportedAppLanguage, TranslationPart]> = [];
  for (const locale of Object.keys(appLanguages) as SupportedAppLanguage[]) {
    for (const part of ["base", "finance", "novel", "settings-details", "mcp"] as const) {
      if (!loaded.has(locale + "/" + part)) queue.push([locale, part]);
    }
  }
  function next() {
    if (!navigator.onLine || !queue.length) return;
    const [locale, part] = queue.shift()!;
    void loadLocalePart(locale, part).catch(() => undefined).then(() => schedule(next));
  }
  window.setTimeout(() => schedule(() => { void installFallback().then(() => schedule(next)); }), 15000);
}

export default i18n;
