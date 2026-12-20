/** Ordinary list previews are summaries, not an editor for internal references. */
export function noteListPreview(text: string, labels: { mindmap: string; diagram: string }): string {
  const summary = text
    .replace(/```mermaid\s+([\s\S]*?)```/gi, (_, source: string) =>
      /^\s*mindmap\b/i.test(source) ? labels.mindmap : labels.diagram)
    .replace(/!\[\[mindmap:[a-f\d-]{32,36}\]\]/gi, labels.mindmap)
    .replace(/(?:^|\s)\^blk[a-f\d]{32}\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Rich-text plainText drops code fences, so a diagram-only note needs a label too.
  if (/^mindmap\s+root\s*\(/i.test(summary)) return labels.mindmap;
  if (/^(?:graph|flowchart)\s+(?:TD|TB|BT|RL|LR)\b/i.test(summary)) return labels.diagram;
  return summary.slice(0, 160);
}

/** Use the shortest unambiguous path suffix, keeping the full path for tooltips. */
export function compactNotebookLabels(paths: Map<string, string>): Map<string, { text: string; path: string }> {
  const entries = [...paths.entries()].map(([id, path]) => ({ id, path, parts: path.split(" / ") }));
  // 统计各级后缀后按需消歧，避免每个笔记本都扫描所有路径。
  const counts = new Map<string, number>();
  for (const { parts } of entries) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const suffix = parts.slice(i).join(" / ");
      counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
    }
  }
  return new Map(entries.map(({ id, path, parts }) => {
    let start = parts.length - 1;
    let text = parts[start];
    while (start > 0 && counts.get(text)! > 1) text = parts[--start] + " / " + text;
    return [id, { text, path }];
  }));
}

/** Minimum row height including the 4px gap, scaled to the rendered text for virtualization. */
export function noteListRowHeight(titleOnly: boolean, searchQuery?: string, textScale = 1): number {
  // Searching always retains its matched-field badge and two-line snippet.
  return Math.ceil((searchQuery ? 124 : titleOnly ? 40 : 80) * textScale);
}
