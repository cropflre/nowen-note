const SEARCH_LOCATE_EVENT = "nowen:search-locate";
const PENDING_TTL_MS = 15_000;
const READING_POSITION_SUPPRESS_MS = 3_500;

export interface SearchLocateRequest {
  targetId: string;
  query: string;
  requestId: number;
  createdAt: number;
}

let sequence = 0;
let pendingRequest: SearchLocateRequest | null = null;
const appliedUntilByTarget = new Map<string, number>();

function pruneExpiredSuppressions(now: number): void {
  for (const [targetId, until] of appliedUntilByTarget.entries()) {
    if (until <= now) appliedUntilByTarget.delete(targetId);
  }
}

export function requestSearchLocate(targetId: string, rawQuery: string): SearchLocateRequest | null {
  const normalizedTargetId = (targetId || "").trim();
  const query = (rawQuery || "").trim();
  if (!normalizedTargetId || !query) return null;

  const now = Date.now();
  pruneExpiredSuppressions(now);
  const request: SearchLocateRequest = {
    targetId: normalizedTargetId,
    query,
    requestId: ++sequence,
    createdAt: now,
  };
  pendingRequest = request;
  appliedUntilByTarget.set(normalizedTargetId, now + READING_POSITION_SUPPRESS_MS);

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<SearchLocateRequest>(SEARCH_LOCATE_EVENT, { detail: request }));
  }
  return request;
}

export function peekSearchLocate(targetId: string): SearchLocateRequest | null {
  if (!pendingRequest) return null;
  if (Date.now() - pendingRequest.createdAt > PENDING_TTL_MS) {
    pendingRequest = null;
    return null;
  }
  return pendingRequest.targetId === targetId ? pendingRequest : null;
}

export function consumeSearchLocate(targetId: string): SearchLocateRequest | null {
  const matched = peekSearchLocate(targetId);
  if (!matched) return null;
  pendingRequest = null;
  markSearchLocateApplied(targetId);
  return matched;
}

export function markSearchLocateApplied(targetId: string): void {
  const normalizedTargetId = (targetId || "").trim();
  if (!normalizedTargetId) return;
  const now = Date.now();
  pruneExpiredSuppressions(now);
  appliedUntilByTarget.set(normalizedTargetId, now + READING_POSITION_SUPPRESS_MS);
}

export function hasActiveSearchLocate(targetId: string): boolean {
  const normalizedTargetId = (targetId || "").trim();
  if (!normalizedTargetId) return false;
  if (peekSearchLocate(normalizedTargetId)) return true;
  const until = appliedUntilByTarget.get(normalizedTargetId);
  if (typeof until !== "number") return false;
  if (until <= Date.now()) {
    appliedUntilByTarget.delete(normalizedTargetId);
    return false;
  }
  return true;
}

export function subscribeSearchLocate(listener: (request: SearchLocateRequest) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<SearchLocateRequest>).detail;
    if (detail && detail.targetId && detail.query) listener(detail);
  };
  window.addEventListener(SEARCH_LOCATE_EVENT, handler);
  return () => window.removeEventListener(SEARCH_LOCATE_EVENT, handler);
}

export function resetSearchLocateForTests(): void {
  pendingRequest = null;
  appliedUntilByTarget.clear();
  sequence = 0;
}
