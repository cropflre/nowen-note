import { isAndroidNativeRuntime, isMobileAccountLoginRequested, isMobileLocalMode } from "./mobileLocalMode";

const ACTIVE_SESSION_KEY = "nowen.activeSession.v1";
const SERVER_URL_KEY = "nowen-server-url";
const ACCESS_TOKEN_KEY = "nowen-token";
const REFRESH_TOKEN_KEY = "nowen-refresh-token";
const FORCE_LOCAL_KEY = "nowen-mobile-force-local-mode";

interface PersistedNativeSession {
  serverUrl: string;
  token: string;
  refreshToken?: string | null;
}

type SecureStorageModule = typeof import("@aparajita/capacitor-secure-storage");

let secureStoragePromise: Promise<SecureStorageModule | null> | null = null;
let sessionMutationEpoch = 0;
let mutationQueue: Promise<void> = Promise.resolve();

function isValidHttpUrl(url: unknown): url is string {
  return typeof url === "string" && /^https?:\/\/.+/i.test(url.trim());
}

async function getSecureStorage(): Promise<SecureStorageModule | null> {
  if (!isAndroidNativeRuntime()) return null;
  if (!secureStoragePromise) {
    secureStoragePromise = import("@aparajita/capacitor-secure-storage")
      .then(async (mod) => {
        try { await mod.SecureStorage.setKeyPrefix("nowen_"); } catch { /* already configured */ }
        return mod;
      })
      .catch(() => null);
  }
  return secureStoragePromise;
}

function readCurrentSessionFromLocalStorage(): PersistedNativeSession | null {
  try {
    const token = localStorage.getItem(ACCESS_TOKEN_KEY)?.trim() || "";
    const serverUrl = localStorage.getItem(SERVER_URL_KEY)?.trim().replace(/\/+$/, "") || "";
    const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY)?.trim() || null;
    if (!token || !isValidHttpUrl(serverUrl)) return null;
    return { serverUrl, token, refreshToken };
  } catch {
    return null;
  }
}

/**
 * Mirror the active Android/Harmony remote session into native SecureStorage so
 * process kills before WebView flushes localStorage do not silently revert to
 * the device-only local account on next launch.
 */
export async function persistNativeActiveSession(override?: Partial<PersistedNativeSession>): Promise<void> {
  if (!isAndroidNativeRuntime() || isMobileLocalMode()) return;
  const current = readCurrentSessionFromLocalStorage();
  const token = (override?.token ?? current?.token ?? "").trim();
  const serverUrl = (override?.serverUrl ?? current?.serverUrl ?? "").trim().replace(/\/+$/, "");
  const refreshToken = override?.refreshToken !== undefined
    ? (override.refreshToken?.trim() || null)
    : (current?.refreshToken ?? null);
  if (!token || !isValidHttpUrl(serverUrl)) return;

  const epoch = ++sessionMutationEpoch;
  const task = mutationQueue.then(async () => {
    if (epoch !== sessionMutationEpoch) return;
    const storage = await getSecureStorage();
    if (!storage || epoch !== sessionMutationEpoch) return;
    try {
      const payload: PersistedNativeSession = { serverUrl, token, refreshToken };
      await storage.SecureStorage.set(ACTIVE_SESSION_KEY, JSON.stringify(payload));
    } catch {
      /* localStorage remains primary; native backup failure must not break login */
    }
  });
  mutationQueue = task.catch(() => undefined);
  await task;
}

/** Remove the mirrored remote session so explicit logout or revocation never resurrects it. */
export async function clearNativeActiveSession(): Promise<void> {
  const epoch = ++sessionMutationEpoch;
  if (!isAndroidNativeRuntime()) return;
  const task = mutationQueue.then(async () => {
    if (epoch !== sessionMutationEpoch) return;
    const storage = await getSecureStorage();
    if (!storage || epoch !== sessionMutationEpoch) return;
    try {
      await storage.SecureStorage.remove(ACTIVE_SESSION_KEY);
    } catch {
      /* ignore missing key or storage failure */
    }
  });
  mutationQueue = task.catch(() => undefined);
  await task;
}

/**
 * Restore the mirrored remote session before local-first runtime boot when
 * Android WebView lost localStorage across an abrupt close. Respects explicit
 * local-only mode and explicit account-login switches.
 */
export async function restoreNativeActiveSession(): Promise<boolean> {
  if (!isAndroidNativeRuntime()) return false;
  try {
    if (localStorage.getItem(FORCE_LOCAL_KEY) === "1") return false;
    if (isMobileAccountLoginRequested()) return false;
    const existingToken = localStorage.getItem(ACCESS_TOKEN_KEY)?.trim();
    const existingServer = localStorage.getItem(SERVER_URL_KEY)?.trim();
    if (existingToken && isValidHttpUrl(existingServer)) return false;
  } catch {
    return false;
  }

  const epoch = sessionMutationEpoch;
  const storage = await getSecureStorage();
  if (!storage || epoch !== sessionMutationEpoch) return false;
  try {
    const raw = await storage.SecureStorage.get(ACTIVE_SESSION_KEY);
    if (!raw || epoch !== sessionMutationEpoch) return false;
    if (localStorage.getItem(FORCE_LOCAL_KEY) === "1" || isMobileAccountLoginRequested()) return false;
    const parsed = (typeof raw === "string" ? JSON.parse(raw) : raw) as Partial<PersistedNativeSession> | null;
    const token = typeof parsed?.token === "string" ? parsed.token.trim() : "";
    const serverUrl = typeof parsed?.serverUrl === "string" ? parsed.serverUrl.trim().replace(/\/+$/, "") : "";
    const refreshToken = typeof parsed?.refreshToken === "string" && parsed.refreshToken.trim()
      ? parsed.refreshToken.trim()
      : null;
    if (!token || !isValidHttpUrl(serverUrl)) return false;

    const currentToken = localStorage.getItem(ACCESS_TOKEN_KEY)?.trim() || "";
    const currentServer = localStorage.getItem(SERVER_URL_KEY)?.trim().replace(/\/+$/, "") || "";
    if (currentToken && currentToken !== token) return false;
    if (isValidHttpUrl(currentServer) && currentServer.toLowerCase() !== serverUrl.toLowerCase()) return false;

    if (!currentToken) {
      localStorage.setItem(ACCESS_TOKEN_KEY, token);
      if (refreshToken && !localStorage.getItem(REFRESH_TOKEN_KEY)) {
        localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
      }
    }
    if (!isValidHttpUrl(currentServer)) {
      localStorage.setItem(SERVER_URL_KEY, serverUrl);
    }
    return true;
  } catch {
    return false;
  }
}

/** Reset cached plugin import in tests. */
export function __resetNativeSessionPersistenceForTests(): void {
  secureStoragePromise = null;
  sessionMutationEpoch = 0;
  mutationQueue = Promise.resolve();
}
