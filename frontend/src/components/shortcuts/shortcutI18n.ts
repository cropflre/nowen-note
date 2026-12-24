import type { TFunction } from "i18next";
import { getShortcutCommand, type ShortcutCategory, type ShortcutSurface } from "@/lib/shortcutRegistry";

export function shortcutCommandText(t: TFunction, id: string, field: "label" | "description") {
  const heading = /^heading-(\d+)$/.exec(id);
  const command = getShortcutCommand(id);
  return t(`shortcutUi.commands.${heading ? "heading" : id}.${field}`, {
    ...(heading ? { level: heading[1] } : {}),
    defaultValue: command?.[field] ?? id,
  });
}

export function shortcutCategoryText(t: TFunction, category: ShortcutCategory, field: "label" | "tagline" = "label") {
  return t(`shortcutUi.categories.${category}.${field}`);
}

export function shortcutSurfaceText(t: TFunction, surface: ShortcutSurface) {
  return t(`shortcutUi.ui.${surface === "android" ? "mobile" : surface}`);
}

// The validation API deliberately keeps its existing strings for non-UI callers.
// Resolve known errors here without changing validation or override persistence.
const errorKeys = {
  "快捷键配置不是有效的 JSON": "invalidJson",
  "快捷键配置格式无效": "invalidFormat",
  "不支持的快捷键配置版本": "invalidVersion",
  "快捷键配置缺少 platforms": "missingPlatforms",
  "组合键缺少主按键": "missingPrimary",
  "快捷键必须包含 Ctrl/Cmd 或 Alt，避免影响普通输入和 IME": "needCtrlAlt",
  "该按键由浏览器或开发者工具保留": "reservedKey",
  "Alt+F4 为系统关闭窗口快捷键": "altF4",
  "复制、粘贴、剪切、全选和撤销等平台基础快捷键不可覆盖": "basicReserved",
  "该组合键通常由浏览器开发者工具保留": "devTools",
  "刷新、关闭标签页或退出应用的系统快捷键不可覆盖": "systemReserved",
} as const;

export function shortcutErrorText(t: TFunction, message: string) {
  const key = errorKeys[message as keyof typeof errorKeys];
  if (key) return t(`shortcutUi.errors.${key}`);
  const delimiter = message.indexOf("：");
  if (delimiter >= 0) {
    const id = message.slice(0, delimiter);
    const nested = errorKeys[message.slice(delimiter + 1) as keyof typeof errorKeys];
    if (nested) return `${shortcutCommandText(t, id, "label")}: ${t(`shortcutUi.errors.${nested}`)}`;
  }
  const importErrors = [
    [/^未知平台：(.+)$/u, "unknownPlatform"],
    [/^(.+) 平台配置格式无效$/u, "invalidPlatform"],
    [/^未知命令：(.+)$/u, "unknownCommand"],
    [/^命令不可自定义：(.+)$/u, "notCustomizable"],
    [/^(.+) 目前只支持一个组合键$/u, "singleChord"],
    [/^(.+) 包含无效组合键$/u, "invalidChord"],
  ] as const;
  for (const [pattern, translation] of importErrors) {
    const match = pattern.exec(message);
    if (match) return t(`shortcutUi.errors.${translation}`, { value: match[1] });
  }
  return t("shortcutUi.ui.importFailed");
}
