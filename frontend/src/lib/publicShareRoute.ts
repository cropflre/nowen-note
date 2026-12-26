import { resolveCurrentAppPathname } from "./appPathNavigation";
import { isNativeClientRuntime } from "./serverUrl";

/** The share a visitor opened in a browser. Native clients show shares inside the app instead. */
export function currentShareToken(): string | null {
  if (isNativeClientRuntime()) return null;
  return resolveCurrentAppPathname().match(/^\/share\/([A-Za-z0-9_-]+)$/)?.[1] ?? null;
}
