import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const { createContext } = require("tailwindcss/lib/lib/setupContextUtils");
const { generateRules } = require("tailwindcss/lib/lib/generateRules");
const resolveConfig = require("tailwindcss/resolveConfig");
const loadConfig = require("tailwindcss/loadConfig");

/** 使用主题颜色的类名，不含 hover: 之类的前缀，例如 bg-app-surface、text-tx-primary/80。 */
const THEME_CLASS = /(?<![\w-])((?:bg|text|border|border-[trblxy]|ring|from|to|via|divide|fill|stroke|placeholder)-(?:app|tx|accent|bg|bd|muted|popover|card|foreground|background)-[a-z][a-z-]*(?:\/\d+)?)(?![\w-])/g;

function sourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" || entry.name === "locales" ? [] : sourceFiles(file);
    return entry.name.endsWith(".tsx") ? [file] : [];
  });
}

describe("theme color classes", () => {
  it("every theme color class used by a component produces a style", () => {
    const files = sourceFiles(path.join(frontend, "src"));
    const css = (fs.readdirSync(path.join(frontend, "src"), { recursive: true }) as string[])
      .filter((file) => file.endsWith(".css"))
      .map((file) => fs.readFileSync(path.join(frontend, "src", file), "utf8")).join("\n");
    const config = fs.readdirSync(frontend).find((file) => file.startsWith("tailwind.config."))!;
    const context = createContext(resolveConfig(loadConfig(path.join(frontend, config))));
    const usedBy = new Map<string, string>();
    for (const file of files) {
      for (const [, name] of fs.readFileSync(file, "utf8").matchAll(THEME_CLASS)) {
        if (!usedBy.has(name)) usedBy.set(name, path.relative(frontend, file));
      }
    }
    expect(usedBy.size).toBeGreaterThan(100);

    // 没有样式的类不会报错，只会让弹窗背景变透明、边框变成默认的亮灰色。
    const missing = [...usedBy].filter(([name]) => !generateRules(new Set([name]), context).length
      && !css.includes(`.${name.replace(/\/.*$/, "")}`));
    expect(missing).toEqual([]);
  });
});
