// @vitest-environment node
import { createRequire } from "node:module";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import { describe, expect, it } from "vitest";
import { COMPACT_MARKDOWN_CLASS } from "../compactMarkdown";

const tailwindConfig = createRequire(import.meta.url)("../../../tailwind.config.cjs");

/** 这些类名经过项目的 Tailwind 配置后真正产生的样式规则。 */
async function compile(classes: string) {
  const { root } = await postcss([tailwindcss({ ...tailwindConfig, content: [{ raw: classes, extension: "html" }] })])
    .process("@tailwind utilities", { from: undefined });
  const rules = new Map<string, string>();
  root.walkRules(/^\./, (rule) => { rules.set(rule.selector.replace(/\\/g, ""), rule.nodes.join("; ")); });
  return rules;
}

describe("compact Markdown styles", () => {
  it("only uses class names that produce styles in this project", async () => {
    const selectors = [...(await compile(COMPACT_MARKDOWN_CLASS)).keys()];
    const unused = COMPACT_MARKDOWN_CLASS.split(" ").filter((name) => !selectors.some((selector) => selector.includes(`.${name}`)));
    expect(unused).toEqual([]);
    // 对照：没有启用排版插件，prose-* 不产生任何样式。
    expect([...(await compile("prose prose-ul:pl-5 prose-h3:font-semibold")).keys()]).toEqual([]);
  });

  it("keeps list markers and numbers, bold headings and recognisable links", async () => {
    const rules = await compile(COMPACT_MARKDOWN_CLASS);
    const styles = (element: string) => [...rules].filter(([selector]) => selector.endsWith(` ${element}`)).map(([, body]) => body).join("; ");
    expect(styles("ul")).toContain("list-style-type: disc");
    expect(styles("ol")).toContain("list-style-type: decimal");
    expect(styles("h3")).toContain("font-weight: 600");
    expect(styles("a")).toContain("text-decoration-line: underline");
  });
});
