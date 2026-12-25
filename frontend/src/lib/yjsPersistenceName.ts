// 本机协同副本（IndexedDB）的名字，按服务器、账号和笔记分开。
const YJS_IDB_PREFIX = "nowen-y-v2";

function normalizeScopePart(value: string): string {
  return (value || "unknown").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120);
}

function normalizeUrl(url: string): string {
  return url.replace(/\/+$/, "").toLowerCase();
}

function isLoopbackUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname === "127.0.0.1"
      || u.hostname === "localhost"
      || u.hostname === "::1"
      || u.hostname === "[::1]";
  } catch {
    return false;
  }
}

function getServerScope(): string {
  let server = "";
  try { server = localStorage.getItem("nowen-server-url") || ""; } catch { /* ignore */ }
  const origin = typeof window !== "undefined" && window.location.origin.startsWith("http")
    ? window.location.origin
    : "";
  const isDesktop = typeof window !== "undefined" && !!(window as Window & { nowenDesktop?: { isDesktop?: boolean } }).nowenDesktop?.isDesktop;

  if (isDesktop && ((server && isLoopbackUrl(server)) || (!server && origin && isLoopbackUrl(origin)))) {
    return "local-desktop";
  }
  if (server) return normalizeUrl(server);
  if (origin) return normalizeUrl(origin);
  return "same-origin";
}

/** 当前服务器上这个账号的全部本机协同副本，名字都以它开头。 */
export function getYjsPersistenceScope(userId: string): string {
  return [YJS_IDB_PREFIX, normalizeScopePart(getServerScope()), normalizeScopePart(userId)].join("-");
}

export function getYjsPersistenceName(noteId: string, userId: string): string {
  return `${getYjsPersistenceScope(userId)}-${normalizeScopePart(noteId)}`;
}
