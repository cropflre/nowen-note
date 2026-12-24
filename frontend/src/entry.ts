import "./lib/runtimePrelude";
import "./lib/runtimeCompatibility";
import "./lib/androidCompat";
import { resolveCurrentAppPathname } from "./lib/appPathNavigation";
import { isNativeClientRuntime } from "./lib/serverUrl";
import { appI18nReady, warmOfflineLanguagePacks } from "./i18n";

// Public web shares have no workspace to restore or background sync to start.
const shareMatch = !isNativeClientRuntime()
  && resolveCurrentAppPathname().match(/^\/share\/([A-Za-z0-9_-]+)$/);

void appI18nReady.then(async () => {
  if (shareMatch) {
    const { renderSharedPage } = await import("./sharedPage");
    await renderSharedPage(shareMatch[1]);
  } else {
    await import("./main");
  }
  warmOfflineLanguagePacks();
}).catch(error => {
  // The startup overlay remains visible with the existing diagnostic reporter.
  const reporter = (window as Window & { __NOWEN_REPORT_BOOT_ERROR__?: (source: string, error: unknown, fatal: boolean) => void }).__NOWEN_REPORT_BOOT_ERROR__;
  reporter?.("startup-i18n", error, true);
  console.error("[boot] startup failed", error);
});
