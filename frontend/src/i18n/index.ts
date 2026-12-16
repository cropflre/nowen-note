import i18n, { type Resource } from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import {
  appLanguages,
  normalizeAppLanguage,
  readDesktopSystemLocale,
  syncDocumentLanguage,
  type SupportedAppLanguage,
} from "./locale";
import { installLegacySettingsI18nBridge } from "./legacySettingsI18nBridge";
import zhCN from "./locales/zh-CN.json";
import zhTW from "./locales/zh-TW.json";
import en from "./locales/en.json";
import ja from "./locales/ja.json";
import ko from "./locales/ko.json";

// 所有语言随应用打包，离线启动和切换语言无需请求服务器。
const resources = {
  "zh-CN": { translation: zhCN },
  "zh-TW": { translation: zhTW },
  en: { translation: en },
  ja: { translation: ja },
  ko: { translation: ko },
} satisfies Record<SupportedAppLanguage, Resource[string]>;

const languageDetector = new LanguageDetector();
languageDetector.addDetector({
  name: "desktopSystemLocale",
  lookup() {
    return readDesktopSystemLocale() ?? undefined;
  },
});

function notifyDesktopLanguage(language: SupportedAppLanguage) {
  try {
    if (typeof window === "undefined") return;
    const desktop = (window as unknown as {
      nowenDesktop?: { setLanguage?: (lang: SupportedAppLanguage) => void };
    }).nowenDesktop;
    desktop?.setLanguage?.(language);
  } catch {
    // Ignore when desktop bridge is unavailable.
  }
}

i18n
  .use(languageDetector)
  .use(initReactI18next)
  .init({
    resources,
    supportedLngs: Object.keys(appLanguages),
    load: "currentOnly",
    fallbackLng: "en",
    interpolation: {
      escapeValue: false,
    },
    detection: {
      order: ["localStorage", "desktopSystemLocale", "navigator"],
      lookupLocalStorage: "i18nextLng",
      caches: [],
      convertDetectedLanguage: (lng) => normalizeAppLanguage(lng),
    },
  });

const initialLanguage = syncDocumentLanguage(i18n.resolvedLanguage || i18n.language);
notifyDesktopLanguage(initialLanguage);

i18n.on("languageChanged", (lng) => {
  const normalized = syncDocumentLanguage(lng);
  notifyDesktopLanguage(normalized);
});

// Release compatibility: translate only known legacy hardcoded copy inside SettingsModal.
// The bridge is DOM-scoped and does not touch the note/editor workspace.
installLegacySettingsI18nBridge(i18n);

export default i18n;
