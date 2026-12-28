"use strict";

const fs = require("node:fs");
const path = require("node:path");

// 独立文件窗口使用隔离的会话，启动时只读取主应用上次使用的语言，不接触笔记库和登录态。
function readDesktopLanguage(root) {
  try {
    const value = fs.readFileSync(path.join(root, "ui-language"), "utf8").trim();
    return normalizeLocale(value) === value ? value : null;
  } catch { return null; }
}

function rememberDesktopLanguage(root, language) {
  if (!language || normalizeLocale(language) !== language) return;
  try {
    fs.writeFileSync(path.join(root, "ui-language"), language, { encoding: "utf8", mode: 0o600 });
  } catch { /* 目录不可写时仍允许本次切换。 */ }
}

// 与前端 locale.ts 保持一致，空值交给下一项系统偏好。
function normalizeLocale(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const [language, variant] = raw.trim().toLowerCase().split(/[-_.]/);
  if (language === "zh") {
    return ["hant", "tw", "hk", "mo"].includes(variant) ? "zh-TW" : "zh-CN";
  }
  if (language === "ja" || language === "ko") return language;
  return "en";
}

/**
 * Resolve the desktop system language from POSIX environment variables and Electron/OS locale.
 *
 * Priority:
 *   1. LC_ALL
 *   2. LC_MESSAGES
 *   3. LANG
 *   4. Electron app.getLocale() (passed in as appLocale)
 *   5. Intl.DateTimeFormat().resolvedOptions().locale (passed in as intlLocale)
 *   6. Fallback: "en"
 */
function resolveSystemLocale({ env = process.env, appLocale, intlLocale } = {}) {
  const safeEnv = env && typeof env === "object" ? env : {};
  const candidates = [
    safeEnv.LC_ALL,
    safeEnv.LC_MESSAGES,
    safeEnv.LANG,
    appLocale,
    intlLocale,
  ];

  for (const candidate of candidates) {
    const normalized = normalizeLocale(candidate);
    if (normalized) return normalized;
  }

  try {
    const runtimeLocale = Intl.DateTimeFormat().resolvedOptions().locale;
    const normalized = normalizeLocale(runtimeLocale);
    if (normalized) return normalized;
  } catch {
    // Ignore Intl errors in restricted runtimes.
  }

  return "en";
}

function isChineseLocale(locale) {
  return normalizeLocale(locale)?.startsWith("zh-") ?? false;
}

module.exports = {
  readDesktopLanguage,
  rememberDesktopLanguage,
  normalizeLocale,
  resolveSystemLocale,
  isChineseLocale,
};
