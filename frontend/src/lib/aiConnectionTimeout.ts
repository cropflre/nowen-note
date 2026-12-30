/** Reverse proxies can return a bare 504 before the Nowen backend responds. */
export function isConnectionTimeout(error: unknown): boolean {
  const failure = error as { code?: string; status?: number } | undefined;
  return failure?.code === "AI_UPSTREAM_TIMEOUT" || failure?.status === 504;
}
