/**
 * 把 data: 地址解码成文件内容。页面的安全策略（connect-src）不允许 fetch(data:)，不能靠请求读取。
 * 只解码合法的 %XX，手写 SVG 里的 width="100%" 原样保留。
 */
export function dataUrlToBlob(url: string): Blob {
  const header = /^data:([^,]*?)(;base64)?,/i.exec(url);
  if (!header) throw new Error("INVALID_DATA_URL");
  const type = header[1] || "text/plain";
  const body = url.slice(header[0].length).replace(/(?:%[0-9a-f]{2})+/gi, (encoded) => decodeURIComponent(encoded));
  if (!header[2]) return new Blob([body], { type });
  const binary = atob(body), bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type });
}
