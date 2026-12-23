// 单独成文件：正文规整会被 api 加载链引用，不能再反过来依赖 api。
export function toInlineAttachmentUrl(url: string): string {
  if (!url.startsWith("/api/attachments/")) return url;
  if (/[?&]inline=1\b/.test(url)) return url;

  const hashIndex = url.indexOf("#");
  const base = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : "";
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}inline=1${hash}`;
}
