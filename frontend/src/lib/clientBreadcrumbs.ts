/**
 * Lightweight in-memory diagnostic breadcrumbs (ring buffer, max 20 items).
 *
 * Captures high-level pre-crash context (view/hash navigation, online/offline
 * transitions, page visibility changes, and failed API route templates) so
 * developers can reproduce bugs without ever storing note titles, note bodies,
 * credentials, or query tokens.
 */

export type BreadcrumbType = "nav" | "api" | "network" | "visibility" | "action";

export interface ClientBreadcrumb {
  at: string;
  type: BreadcrumbType;
  message: string;
  data?: Record<string, string | number | boolean>;
}

const MAX_BREADCRUMBS = 20;
const breadcrumbs: ClientBreadcrumb[] = [];
let listenersInstalled = false;

const SECRET_QUERY_OR_TOKEN_PATTERN =
  /([?&](?:sig|signature|token|access_token|refresh_token|key|api_key|apikey|secret|password|ticket|code|auth)=)[^&#\s]+/gi;
const SHARE_PATH_PATTERN = /\/(share|public|notebook-share|plugin-inbound|invite)\/[^/?#\s]+/gi;
const UUID_SEGMENT_PATTERN = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi;

function sanitizeBreadcrumbText(raw: string, maxLength = 160): string {
  const cleaned = raw
    .replace(SHARE_PATH_PATTERN, "/$1/[redacted]")
    .replace(UUID_SEGMENT_PATTERN, "/:id")
    .replace(SECRET_QUERY_OR_TOKEN_PATTERN, "$1[REDACTED]")
    .trim();
  return cleaned.length <= maxLength ? cleaned : `${cleaned.slice(0, maxLength - 3)}...`;
}

function sanitizeSafeLocationPath(): string {
  if (typeof window === "undefined" || !window.location) return "/";
  const pathname = sanitizeBreadcrumbText(window.location.pathname || "/", 120);
  const hashRoute = (window.location.hash || "").split("?")[0];
  const safeHash = hashRoute && hashRoute.length <= 48 ? sanitizeBreadcrumbText(hashRoute, 48) : "";
  return safeHash ? `${pathname}${safeHash}` : pathname;
}

export function recordBreadcrumb(input: {
  type: BreadcrumbType;
  message: string;
  data?: Record<string, string | number | boolean | undefined>;
}): void {
  try {
    const message = sanitizeBreadcrumbText(input.message, 160);
    if (!message) return;

    let cleanData: Record<string, string | number | boolean> | undefined;
    if (input.data) {
      const entries = Object.entries(input.data).slice(0, 8);
      for (const [k, v] of entries) {
        if (v === undefined) continue;
        if (!cleanData) cleanData = {};
        cleanData[k.slice(0, 32)] = typeof v === "string" ? sanitizeBreadcrumbText(v, 100) : v;
      }
    }

    breadcrumbs.push({
      at: new Date().toISOString(),
      type: input.type,
      message,
      ...(cleanData ? { data: cleanData } : {}),
    });
    while (breadcrumbs.length > MAX_BREADCRUMBS) {
      breadcrumbs.shift();
    }
  } catch {
    /* never interfere with app flow */
  }
}

export function getClientBreadcrumbs(limit = MAX_BREADCRUMBS): ClientBreadcrumb[] {
  if (limit <= 0) return [];
  return breadcrumbs.slice(-limit).map((item) => ({
    ...item,
    ...(item.data ? { data: { ...item.data } } : {}),
  }));
}

export function clearClientBreadcrumbs(): void {
  breadcrumbs.length = 0;
}

export function installGlobalBreadcrumbCapture(): void {
  if (listenersInstalled || typeof window === "undefined") return;
  listenersInstalled = true;

  recordBreadcrumb({
    type: "nav",
    message: `enter ${sanitizeSafeLocationPath()}`,
    data: { online: typeof navigator !== "undefined" ? navigator.onLine !== false : true },
  });

  window.addEventListener("online", () => {
    recordBreadcrumb({ type: "network", message: "network online" });
  });
  window.addEventListener("offline", () => {
    recordBreadcrumb({ type: "network", message: "network offline" });
  });
  window.addEventListener("popstate", () => {
    recordBreadcrumb({ type: "nav", message: `route ${sanitizeSafeLocationPath()}` });
  });
  window.addEventListener("hashchange", () => {
    recordBreadcrumb({ type: "nav", message: `route ${sanitizeSafeLocationPath()}` });
  });

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      recordBreadcrumb({
        type: "visibility",
        message: `page ${document.visibilityState}`,
      });
    });
  }
}
