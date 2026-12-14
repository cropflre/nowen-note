// 由 scripts/sync-novel-engine.mjs 从 backend/src/novel-studio/engine 生成，请勿手改。
/** 引擎内部共用的文本工具；正则只用旧版 WebView 也支持的语法（不用后行断言、命名组）。 */

/** 遮罩字符：规则里的“分句内任意字”都排除换行，遮住的区域因此不会被跨越。 */
export const MASK = "\n";

/** 富文本行内原子节点（图片、公式等）的占位符 */
export const INLINE_ATOM = String.fromCharCode(0xfffc);

function isCjkCode(code: number): boolean {
  return (code >= 0x4e00 && code <= 0x9fff)
    || (code >= 0x3400 && code <= 0x4dbf)
    || (code >= 0x3040 && code <= 0x30ff)
    || (code >= 0xac00 && code <= 0xd7af)
    || (code >= 0xf900 && code <= 0xfaff)
    || code === 0x3005
    || code === 0x3007;
}

function isLatinWordCode(code: number): boolean {
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || (code >= 0xc0 && code <= 0x24f && code !== 0xd7 && code !== 0xf7);
}

/** 字数：汉字/假名/谚文逐字计，连续的字母数字算一个词，标点空白不计。 */
export function countWords(text: string): number {
  let count = 0;
  let inWord = false;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (isCjkCode(code)) {
      count += 1;
      inWord = false;
    } else if (code >= 0xd840 && code <= 0xd87f) {
      // 扩展区汉字占两个 UTF-16 单元
      count += 1;
      index += 1;
      inWord = false;
    } else if (isLatinWordCode(code)) {
      if (!inWord) count += 1;
      inWord = true;
    } else if (inWord && (code === 39 || code === 45 || code === 46 || code === 0x2019)) {
      // don't / well-known / 3.14 仍是一个词
      inWord = index + 1 < text.length && isLatinWordCode(text.charCodeAt(index + 1));
    } else {
      inWord = false;
    }
  }
  return count;
}

/** 粗略 Token 估算：全角字符按 1 个，其余按 4 个字符 1 个。 */
export function estimateTokens(text: string): number {
  let wide = 0;
  let narrow = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) >= 0x2e80) wide += 1;
    else narrow += 1;
  }
  return Math.ceil(wide + narrow / 4);
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
}

export function repeatMask(length: number): string {
  return length > 0 ? MASK.repeat(length) : "";
}

export interface TextRange {
  start: number;
  end: number;
}

/** 把若干区间替换成等长遮罩，保持其余字符的列号不变；ranges 须按起点升序且互不重叠。 */
export function maskRanges(text: string, ranges: readonly TextRange[]): string {
  if (ranges.length === 0) return text;
  let result = "";
  let cursor = 0;
  for (const range of ranges) {
    result += text.slice(cursor, range.start) + repeatMask(range.end - range.start);
    cursor = range.end;
  }
  return result + text.slice(cursor);
}

/* ------------------------------------------------------------------ 分句 */

const SENTENCE_END = /[。！？!?]+(?:…+|[~～])?|(?:…+|\.{3,})(?=\s*$)/g;

export interface SentenceSpan extends TextRange {
  text: string;
}

/**
 * 按句末标点切句。省略号只有落在末尾才算一句结束，
 * 否则“我……我不知道”会被切成碎片，拉低均长。
 */
export function splitSentences(text: string, offset = 0): SentenceSpan[] {
  const sentences: SentenceSpan[] = [];
  let cursor = 0;
  const push = (end: number) => {
    const raw = text.slice(cursor, end);
    const lead = raw.length - raw.replace(/^\s+/, "").length;
    const trimmed = raw.trim();
    if (trimmed) {
      const start = offset + cursor + lead;
      sentences.push({ start, end: start + trimmed.length, text: trimmed });
    }
    cursor = end;
  };
  SENTENCE_END.lastIndex = 0;
  let match = SENTENCE_END.exec(text);
  while (match) {
    push(match.index + match[0].length);
    match = SENTENCE_END.exec(text);
  }
  push(text.length);
  return sentences;
}

/* ------------------------------------------------------------------ 引号 */

export interface QuoteSpan extends TextRange {
  innerStart: number;
  innerEnd: number;
  /** 段末没有闭引号（多段长台词的写法） */
  unclosed: boolean;
}

const QUOTE_PAIRS: Record<string, string> = { "“": "”", "「": "」", "『": "』" };

/** 取出一行内最外层的引号区间，支持 “” 「」 『』 以及直引号。 */
export function findQuotes(text: string): QuoteSpan[] {
  const quotes: QuoteSpan[] = [];
  let index = 0;
  while (index < text.length) {
    const open = text[index];
    const close = QUOTE_PAIRS[open];
    let closeIndex = -1;
    let unclosed = false;
    if (close) {
      closeIndex = text.indexOf(close, index + 1);
      // 误把闭引号也打成开引号：“走吧。“他说
      if (closeIndex < 0) closeIndex = text.indexOf(open, index + 1);
      if (closeIndex < 0) {
        closeIndex = text.length;
        unclosed = true;
      }
    } else if (open === "\"" || open === "＂") {
      closeIndex = text.indexOf(open, index + 1);
    }
    if (closeIndex < 0) {
      index += 1;
      continue;
    }
    const end = unclosed ? closeIndex : closeIndex + 1;
    quotes.push({ start: index, end, innerStart: index + 1, innerEnd: closeIndex, unclosed });
    index = Math.max(end, index + 1);
  }
  return quotes;
}

export const SPEECH_VERBS = "(?:说|道|问|答|喊|叫|吼|骂|嚷|劝|催|叹|应|哼|嘀咕|嘟囔|嘟哝|咕哝|喃喃|呢喃|低语|开口|出声|开腔|搭腔|解释|提醒|补充|接话|接口|插嘴|插话|打断|吩咐|命令|警告|附和|抗议|辩解|强调|宣布|呵斥|怒斥|重复|安慰|打趣|调侃|回(?:了)?一?句|丢下一句|来了?一句)";

const SPEECH_TAIL = new RegExp(`^[，,\\s]*[^，。！？；：:,!?;\\n]{0,14}${SPEECH_VERBS}`);
const TERM_TAIL = /^(?:的|之|这|那|是|二字|两字|两个字|三个字|四个字|几个字|一词|一说)/;
const SIGN_LEAD = /(?:写着|刻着|印着|标着|贴着|写有|刻有|印有|名为|叫做|叫作|所谓(?:的)?|号称|人称)[：:]?\s*$/;
const INNER_SENTENCE_END = /[。！？!?…—~～，,]\s*$/;

/**
 * 区分台词与被引用的词语：
 * 他就是传说中的“剑圣” 里的引号不是台词，不应从叙事里剔除，也不应算一轮对话。
 */
export function isSpeechQuote(text: string, quote: QuoteSpan): boolean {
  const inner = text.slice(quote.innerStart, quote.innerEnd).trim();
  if (!inner || inner.replace(/\n/g, "") === "") return false;
  const lead = text.slice(0, quote.start);
  if (SIGN_LEAD.test(lead)) return false;
  if (quote.unclosed || INNER_SENTENCE_END.test(inner)) return true;
  if (/[：:]\s*$/.test(lead)) return true;
  const tail = text.slice(quote.end);
  if (!lead.trim() && !tail.trim()) return true;
  return !TERM_TAIL.test(tail) && SPEECH_TAIL.test(tail);
}

export function findSpeechQuotes(text: string): QuoteSpan[] {
  return findQuotes(text).filter((quote) => isSpeechQuote(text, quote));
}

/* ------------------------------------------------------------------ 摘录 */

const SNIPPET_SIDE = 14;

/** 以命中片段为中心截取一小段原文，供列表展示与人工核对。 */
export function makeSnippet(text: string, start: number, end: number): string {
  const limitedEnd = Math.min(end, start + 60);
  const from = Math.max(0, start - SNIPPET_SIDE);
  const to = Math.min(text.length, limitedEnd + SNIPPET_SIDE);
  const body = text.slice(from, to).trim();
  return `${from > 0 ? "…" : ""}${body}${to < text.length ? "…" : ""}`;
}

export function roundTo(value: number, digits: number): number {
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}
