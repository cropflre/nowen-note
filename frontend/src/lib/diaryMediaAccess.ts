/**
 * 说说附件的签名地址。下载要带签名（<img> 带不了登录凭证），服务端随说说数据下发；
 * 草稿里的上传和手机端本地时间线另行换签。
 */
const signedPaths = new Map<string, string>();

export function rememberDiaryAccessUrls(urls?: Record<string, string> | null): void {
  for (const [id, path] of Object.entries(urls || {})) signedPaths.set(id, path);
}

/** 没有签名地址时给原始路径：旧版服务端仍按原始路径提供文件。 */
export function diaryAttachmentPath(id: string): string {
  return signedPaths.get(id) || `/api/diary/attachments/${id}`;
}

export function clearDiaryAccessUrls(): void {
  signedPaths.clear();
}

if (typeof window !== "undefined") {
  window.addEventListener("nowen:server-url-changed", clearDiaryAccessUrls);
  window.addEventListener("nowen:token-changed", (event) => {
    if ((event as CustomEvent<{ authenticated?: boolean }>).detail?.authenticated === false) clearDiaryAccessUrls();
  });
}
