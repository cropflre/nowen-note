import type { GlobalAttributes } from "@tiptap/core";

/**
 * 文字的颜色、字体、字号里出现 CSS 变量时，那不是用户选的样式：旧版安卓上合并段落，
 * 浏览器会把编辑器主题的 `color: var(--pm-text)` 等写进页面，随后存进正文。
 * 读写时都忽略，合并进标题的文字才会恢复标题字号，转 Markdown 和导出也不会带出它们。
 */
export function isThemeStyle(value: unknown): boolean {
  return typeof value === "string" && value.includes("var(");
}

/** 给颜色、字体、字号这些属性加上“忽略主题样式”。 */
export function withoutThemeStyles(groups: GlobalAttributes): GlobalAttributes {
  return groups.map((group) => ({
    ...group,
    attributes: Object.fromEntries(Object.entries(group.attributes).map(([name, attribute]) => [name, {
      ...attribute,
      parseHTML: (element: HTMLElement) => {
        const value = attribute?.parseHTML?.(element);
        return isThemeStyle(value) ? null : value;
      },
      renderHTML: (values: Record<string, unknown>) => (isThemeStyle(values[name]) ? {} : attribute?.renderHTML?.(values) ?? {}),
    }])),
  }));
}
