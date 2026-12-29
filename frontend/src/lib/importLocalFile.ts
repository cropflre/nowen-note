import { api, getCurrentWorkspace, getServerUrl } from "./api";
import { getOfflineQueueStorageKey } from "./offlineScope";

const types = new Map([
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ["pdf", "application/pdf"],
]);

export function localFileScope() {
  return { workspaceId: getCurrentWorkspace(), server: getServerUrl(), account: getOfflineQueueStorageKey() };
}

// 文件管理按原格式接收副本。退出登录、切换服务端或工作区时不重试，不在新范围展示成功。
export async function importLocalFile(
  { name, bytes }: { name: string; bytes: ArrayBuffer },
  { workspaceId, server, account }: ReturnType<typeof localFileScope>,
) {
  const type = types.get(name.split(".").pop()?.toLowerCase() ?? "");
  if (!type || !bytes.byteLength) throw new Error();
  const current = () => workspaceId === getCurrentWorkspace() && server === getServerUrl() && account === getOfflineQueueStorageKey();
  if (!current()) throw new Error();
  await api.files.upload(new File([bytes], name, { type }), { workspaceId });
  if (!current()) throw new Error();
}
