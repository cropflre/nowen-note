// Used only by Vitest's synchronous fixtures. The production build eliminates this module.
import zhCN from "./locales/zh-CN.json";
import zhTW from "./locales/zh-TW.json";
import en from "./locales/en.json";
import ja from "./locales/ja.json";
import ko from "./locales/ko.json";
export const testResources = {
  "zh-CN": { translation: zhCN }, "zh-TW": { translation: zhTW },
  en: { translation: en }, ja: { translation: ja }, ko: { translation: ko },
};
