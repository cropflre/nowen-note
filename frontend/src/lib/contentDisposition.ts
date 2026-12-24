function decode(value: string): string {
  try { return decodeURIComponent(value); }
  catch { return value; }
}

/** 从 Content-Disposition 取文件名；服务端的普通 filename 也是编码过的。 */
export function filenameFromDisposition(value: string | null | undefined): string | null {
  if (!value) return null;
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(value);
  if (utf8?.[1]) return decode(utf8[1].trim().replace(/^"|"$/g, ""));
  const plain = /filename="?([^";]+)"?/i.exec(value);
  return plain?.[1] ? decode(plain[1].trim()) : null;
}
