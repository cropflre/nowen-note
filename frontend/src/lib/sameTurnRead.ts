// Share only synchronous subscribers to the same JSON read. Even while the
// network is slow, a later refresh (e.g. after a write) starts a fresh read.
const reads = new Map<string, Promise<unknown>>();

export function sameTurnRead<T>(
  path: string,
  baseUrl: string,
  workspace: string,
  token: string | null,
  load: () => Promise<T>,
): Promise<T> {
  const key = JSON.stringify([baseUrl, workspace, token, path]);
  const pending = reads.get(key);
  if (pending) return pending as Promise<T>;
  const promise = load();
  reads.set(key, promise);
  queueMicrotask(() => reads.delete(key));
  return promise;
}
