/**
 * 轻量零依赖文字语音朗读工具（Issue #336）。
 *
 * - 基于浏览器 / Electron 原生 Web Speech API（window.speechSynthesis），不引入第三方体积与原生插件债；
 * - 自动清理代码块 / Mermaid 源码、URL 与 Markdown 符号，只朗读可读正文；
 * - 按中英文句末标点与最大长度切分短句队列播放，避免 Chromium 长文本超过 15 秒静默中断。
 */

const MAX_SEGMENT_LENGTH = 120;

export const READ_ALOUD_RATES = [0.75, 1, 1.25, 1.5, 2] as const;
export type ReadAloudRate = (typeof READ_ALOUD_RATES)[number];

export function isReadAloudSupported(): boolean {
  return (
    typeof window !== "undefined"
    && "speechSynthesis" in window
    && typeof window.speechSynthesis?.speak === "function"
    && typeof SpeechSynthesisUtterance !== "undefined"
  );
}

/** 清理 Markdown/代码/Mermaid 噪音，保留自然语言段落。 */
export function stripNonReadableContent(raw: string): string {
  if (!raw) return "";
  return raw
    // 移除围栏代码块（含 mermaid / 代码源码，不朗读图表 DSL）
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/~~~[\s\S]*?~~~/g, "\n")
    // 移除独立公式块
    .replace(/\$\$[\s\S]*?\$\$/g, "\n")
    // 图片语法 ![alt](url) -> alt
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    // 链接语法 [text](url) -> text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    // 裸 URL 不朗读
    .replace(/https?:\/\/[^\s)）]+/g, "")
    // HTML 标签
    .replace(/<[^>]+>/g, " ")
    // Markdown 行首标题/列表/引用符号与行内强调符号
    .replace(/^[ \t]*(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+|>\s+)/gm, "")
    .replace(/[*_~`]+/g, "")
    // 折叠连续空白
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** 将标题与正文切分为适合语音合成的短句队列。 */
export function extractReadableSegments(title: string, contentText: string): string[] {
  const segments: string[] = [];
  const pushChunk = (rawChunk: string) => {
    const trimmed = rawChunk.trim();
    if (!trimmed) return;
    if (trimmed.length <= MAX_SEGMENT_LENGTH) {
      segments.push(trimmed);
      return;
    }
    // 超长无标点句子按逗号或固定长度二次切分，防止浏览器 15s 截断
    const subParts = trimmed.split(/(?<=[，,、：:])/);
    let buf = "";
    for (const part of subParts) {
      if ((buf + part).length > MAX_SEGMENT_LENGTH && buf) {
        segments.push(buf.trim());
        buf = part;
      } else {
        buf += part;
      }
      while (buf.length > MAX_SEGMENT_LENGTH) {
        segments.push(buf.slice(0, MAX_SEGMENT_LENGTH).trim());
        buf = buf.slice(MAX_SEGMENT_LENGTH);
      }
    }
    if (buf.trim()) segments.push(buf.trim());
  };

  const cleanTitle = stripNonReadableContent(title);
  if (cleanTitle) pushChunk(cleanTitle);

  const cleanBody = stripNonReadableContent(contentText);
  if (!cleanBody) return segments;

  for (const line of cleanBody.split("\n")) {
    const trimmedLine = line.trim();
    if (!trimmedLine) continue;
    // 跳过疑似裸 Mermaid 声明行（例如从富文本纯文本抽取的 mermaid 块）
    if (/^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram|gantt|pie|mindmap|gitGraph|timeline)\b/i.test(trimmedLine)) {
      continue;
    }
    const sentences = trimmedLine.split(/(?<=[。！？!?；;])/);
    for (const sentence of sentences) {
      pushChunk(sentence);
    }
  }

  return segments;
}

export function detectSegmentLang(text: string): string {
  const cjkCount = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  return cjkCount > 0 ? "zh-CN" : "en-US";
}
