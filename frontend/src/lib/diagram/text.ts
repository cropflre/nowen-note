/** 中日韩文字、全角符号和表情按一个字宽算。 */
function isWide(codePoint: number): boolean {
  return (codePoint >= 0x1100 && codePoint <= 0x115f)
    || (codePoint >= 0x2600 && codePoint <= 0x27bf)
    || (codePoint >= 0x2e80 && codePoint <= 0xa4cf)
    || (codePoint >= 0xac00 && codePoint <= 0xd7a3)
    || (codePoint >= 0xf900 && codePoint <= 0xfaff)
    || (codePoint >= 0xfe30 && codePoint <= 0xfe6f)
    || (codePoint >= 0xff00 && codePoint <= 0xff60)
    || (codePoint >= 0xffe0 && codePoint <= 0xffe6)
    || (codePoint >= 0x1f000 && codePoint <= 0x1faff)
    || (codePoint >= 0x20000 && codePoint <= 0x3ffff);
}

/** 零宽连接符、变体选择符和组合附加符号不占宽度。 */
function isZeroWidth(codePoint: number): boolean {
  return codePoint === 0x200d
    || (codePoint >= 0xfe00 && codePoint <= 0xfe0f)
    || (codePoint >= 0x300 && codePoint <= 0x36f);
}

export function estimateCharWidth(char: string, fontSize: number): number {
  const codePoint = char.codePointAt(0) ?? 0;
  if (isZeroWidth(codePoint)) return 0;
  if (isWide(codePoint)) return fontSize;
  if (/[MW@%&]/.test(char)) return fontSize * 0.9;
  if (/[A-Z0-9mw_+=<>~#$]/.test(char)) return fontSize * 0.66;
  if (/[\s.,;:'"!|()[\]{}iIjlftr/\\-]/.test(char)) return fontSize * 0.36;
  return fontSize * 0.58;
}

/** 不依赖 DOM 的文字宽度估算，宁可略宽，保证静态 SVG 里放得下。 */
export function estimateTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const char of text) width += estimateCharWidth(char, fontSize);
  return width;
}

/** 不放在行首的收尾标点，留在上一行末尾。 */
const CLOSING_PUNCTUATION = /^[，。、；：！？）】》」』”’…]/;

/** 宽字符各自成块，其余按“单词 / 空白”成块；零宽字符跟随前一个字符。 */
function splitChunks(text: string): string[] {
  const chunks: string[] = [];
  let previous: "wide" | "space" | "word" | null = null;
  let joined = false;
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    const kind = isWide(codePoint) ? "wide" : /\s/.test(char) ? "space" : "word";
    if (chunks.length > 0 && (joined || isZeroWidth(codePoint) || (kind !== "wide" && kind === previous))) {
      chunks[chunks.length - 1] += char;
    } else {
      chunks.push(char);
      previous = kind;
    }
    joined = codePoint === 0x200d;
  }
  return chunks;
}

/** 按宽度换行：保留用户自己的换行，中文逐字断开，西文按单词断开。 */
export function wrapText(text: string, maxWidth: number, fontSize: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r\n?|\n/)) {
    let line = "";
    let lineWidth = 0;
    const append = (chunk: string, width: number) => {
      line += chunk;
      lineWidth += width;
    };
    const breakLine = () => {
      lines.push(line.replace(/\s+$/, ""));
      line = "";
      lineWidth = 0;
    };
    for (const chunk of splitChunks(paragraph)) {
      const width = estimateTextWidth(chunk, fontSize);
      const staysOnLine = lineWidth + width <= maxWidth || /^\s/.test(chunk) || (line && CLOSING_PUNCTUATION.test(chunk));
      if (staysOnLine) {
        append(chunk, width);
        continue;
      }
      if (line) breakLine();
      if (width <= maxWidth) {
        append(chunk, width);
        continue;
      }
      // 单词比一行还长，只能逐字断开。
      for (const char of chunk) {
        const charWidth = estimateCharWidth(char, fontSize);
        if (line && lineWidth + charWidth > maxWidth) breakLine();
        append(char, charWidth);
      }
    }
    breakLine();
  }
  return lines;
}
