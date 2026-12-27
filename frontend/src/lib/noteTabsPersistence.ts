import { getCurrentWorkspace } from "@/lib/api/connection";
import { isConversionMetadataSafe } from "@/lib/encryptedNotes/conversionBarrier";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { getOfflineQueueStorageKey, getOfflineUserId } from "@/lib/offlineScope";
import type { OpenNoteTab } from "@/store/AppContext";

const STORAGE_KEY_PREFIX = "nowen.openNoteTabs.v1:";
const MAX_PERSISTED_NOTE_TABS = 12;

function getSessionStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function getWorkspaceIdSafe(): string {
  try {
    return getCurrentWorkspace() || "personal";
  } catch {
    return "personal";
  }
}

/**
 * 仅在明确身份（已登录账号或手机本机模式）下持久化标签栏，避免跨账号/跨空间串用。
 * 使用 sessionStorage 与目录密码解锁令牌保持同一会话边界：刷新保留、关闭标签页自动清理、
 * 多浏览器标签页之间互不覆盖。
 */
export function getOpenNoteTabsStorageScope(workspaceId = getWorkspaceIdSafe()): string | null {
  const normalizedWorkspace = encodeURIComponent(workspaceId || "personal");
  const userId = getOfflineUserId();
  if (userId !== "anonymous") {
    return `${getOfflineQueueStorageKey()}:${normalizedWorkspace}`;
  }
  try {
    const cachedSelfId = localStorage.getItem("nowen-self-userid")?.trim();
    if (cachedSelfId) {
      return `${getOfflineQueueStorageKey()}:self:${encodeURIComponent(cachedSelfId)}:${normalizedWorkspace}`;
    }
  } catch {
    // 忽略受限存储环境。
  }
  if (isMobileLocalMode()) {
    return `mobile-local:${normalizedWorkspace}`;
  }
  return null;
}

function storageKey(scope: string): string {
  return `${STORAGE_KEY_PREFIX}${encodeURIComponent(scope)}`;
}

function sanitizeOpenNoteTab(raw: unknown): OpenNoteTab | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== "string" || !record.id.trim()) return null;
  const tab: OpenNoteTab = {
    id: record.id,
    title: typeof record.title === "string" ? record.title : "",
    notebookId: typeof record.notebookId === "string" ? record.notebookId : "",
    ...(record.workspaceId === null || typeof record.workspaceId === "string"
      ? { workspaceId: record.workspaceId }
      : {}),
    ...(typeof record.contentFormat === "string" ? { contentFormat: record.contentFormat } : {}),
    ...(typeof record.isLocked === "number" ? { isLocked: record.isLocked } : {}),
    ...(typeof record.isTrashed === "number" ? { isTrashed: record.isTrashed } : {}),
    ...(typeof record.updatedAt === "string" ? { updatedAt: record.updatedAt } : {}),
    ...(record.colorMark === null || typeof record.colorMark === "string"
      ? { colorMark: record.colorMark as OpenNoteTab["colorMark"] }
      : {}),
    ...(typeof record.pinned === "boolean" ? { pinned: record.pinned } : {}),
  };
  return isConversionMetadataSafe(tab) ? tab : null;
}

function normalizeOpenNoteTabs(tabs: readonly unknown[], maxTabs = MAX_PERSISTED_NOTE_TABS): OpenNoteTab[] {
  const seen = new Set<string>();
  const sanitized: OpenNoteTab[] = [];
  for (const item of tabs) {
    const tab = sanitizeOpenNoteTab(item);
    if (!tab || seen.has(tab.id)) continue;
    seen.add(tab.id);
    sanitized.push(tab);
  }
  sanitized.sort((left, right) => {
    if (Boolean(left.pinned) === Boolean(right.pinned)) return 0;
    return left.pinned ? -1 : 1;
  });
  return sanitized.length > maxTabs ? sanitized.slice(0, maxTabs) : sanitized;
}

export function loadPersistedOpenNoteTabs(scope = getOpenNoteTabsStorageScope()): OpenNoteTab[] {
  if (!scope) return [];
  const storage = getSessionStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(storageKey(scope));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return normalizeOpenNoteTabs(parsed);
  } catch {
    return [];
  }
}

export function savePersistedOpenNoteTabs(
  tabs: readonly OpenNoteTab[],
  scope = getOpenNoteTabsStorageScope(),
): void {
  if (!scope) return;
  const storage = getSessionStorage();
  if (!storage) return;
  const key = storageKey(scope);
  try {
    const normalized = normalizeOpenNoteTabs(tabs);
    if (normalized.length === 0) {
      if (storage.getItem(key) !== null) storage.removeItem(key);
      return;
    }
    storage.setItem(key, JSON.stringify(normalized));
  } catch {
    // 存储配额不足或只读会话存储时保留内存态。
  }
}

export function clearPersistedOpenNoteTabs(scope = getOpenNoteTabsStorageScope()): void {
  if (!scope) return;
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    storage.removeItem(storageKey(scope));
  } catch {
    // 忽略只读会话存储。
  }
}

export function clearAllPersistedOpenNoteTabs(): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key?.startsWith(STORAGE_KEY_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // 忽略只读会话存储。
  }
}
