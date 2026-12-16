import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// 启动画面必须在应用模块加载前可用，只嵌入各语言的 boot 文案。
export function inlineBootLocales(html: string): string {
  return html.replace("/* NOWEN_BOOT_LOCALES */ {}", () => {
    const dir = join(__dirname, "src/i18n/locales");
    const locales: Record<string, Record<string, string>> = {};
    for (const file of readdirSync(dir).filter((name) => name.endsWith(".json"))) {
      locales[file.slice(0, -5)] = JSON.parse(readFileSync(join(dir, file), "utf8")).boot;
    }
    // 翻译文本不能关闭内联 script 标签。
    return JSON.stringify(locales).replace(/</g, "\\u003c");
  });
}
