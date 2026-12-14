import { getOfflineQueueStorageKey } from "./offlineScope";

export function parsePluginAppPath(path: string): { matched: boolean; dashboard?: boolean; manage?: boolean; discover?: boolean; studio?: boolean; studioId?: string; personalId?: string; pluginId?: string; pageId?: string; extPluginId?: string; extPath?: string } {
  if (path === "/apps") return { matched: true };
  // Pages of API V4 plugins: /ext/<pluginId>/<route registered by the plugin>.
  const ext = /^\/ext\/([a-z0-9]+(?:[.-][a-z0-9]+)+)(?:\/(.*))?$/.exec(path);
  if (ext && ext[1].length <= 150) return { matched: true, extPluginId: ext[1], extPath: (ext[2] || "").replace(/\/+$/, "") };
  if (path === "/apps/dashboard") return { matched: true, dashboard: true };
  if (path === "/apps/manage") return { matched: true, manage: true };
  // "discover" has no "." or "-", so it can never collide with a /apps/<pluginId>/<pageId> route.
  if (path === "/apps/discover") return { matched: true, discover: true };
  if (path === "/apps/studio") return { matched: true, studio: true };
  const studioId = /^\/apps\/studio\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(path);
  if (studioId) return { matched: true, studio: true, studioId: studioId[1] };
  const personalId = /^\/apps\/personal\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(path);
  if (personalId) return { matched: true, personalId: personalId[1] };
  const match = /^\/apps\/([a-z0-9]+(?:[.-][a-z0-9]+)+)\/([a-z][a-z0-9-]{0,63})$/.exec(path);
  return match && match[1].length <= 150 ? { matched: true, pluginId: match[1], pageId: match[2] } : { matched: false };
}
function pinsKey(): string { return `${getOfflineQueueStorageKey()}:plugin-app-pins:v1`; }
export function loadPluginAppPins(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(pinsKey()) || "[]");
    return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && item.length <= 215))].slice(0, 100) : [];
  } catch { return []; }
}
export function savePluginAppPins(pins: string[]): void {
  try { localStorage.setItem(pinsKey(), JSON.stringify(pins.slice(0, 100))); } catch { /* Device-local preference is optional. */ }
  window.dispatchEvent(new Event("nowen:plugin-app-pins-changed"));
}
