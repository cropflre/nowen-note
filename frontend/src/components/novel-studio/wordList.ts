/** 别名、禁用词等短词：换行、逗号、顿号都算分隔 */
export const splitWords = (text: string): string[] => text.split(/[,，、;；\n]+/).map((word) => word.trim()).filter(Boolean);

/** 口头禅可能自带逗号，只按行拆 */
export const splitPhrases = (text: string): string[] => text.split("\n").map((line) => line.trim()).filter(Boolean);

/** 表单里的数字框：留空表示不限 */
export function parseLimit(text: string): number | null {
  const value = Math.floor(Number(text));
  return text.trim() && value > 0 ? value : null;
}
