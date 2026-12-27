import "./lib/runtimePrelude";
import "./lib/runtimeCompatibility";
import "./lib/androidCompat";
import { currentShareToken } from "./lib/publicShareRoute";
import { appI18nReady, warmOfflineLanguagePacks } from "./i18n";

// Public web shares have no workspace to restore or background sync to start.
const shareToken = currentShareToken();

if (shareToken) {
  void appI18nReady.then(async () => {
    const { renderSharedPage } = await import("./sharedPage");
    await renderSharedPage(shareToken);
  }).catch(error => {
    // The startup overlay remains visible with the existing diagnostic reporter.
    const reporter = (window as Window & { __NOWEN_REPORT_BOOT_ERROR__?: (source: string, error: unknown, fatal: boolean) => void }).__NOWEN_REPORT_BOOT_ERROR__;
    reporter?.("startup-i18n", error, true);
    console.error("[boot] startup failed", error);
  });
} else {
  // Download main.tsx in parallel with the active language pack instead of chaining them
  // serially; main.tsx still awaits appI18nReady before mounting React.
  const mainModule = import("./main");
  void Promise.all([appI18nReady, mainModule]).then(() => {
    // Not for shares: a visitor cannot switch the language, and would download four more for nothing.
    warmOfflineLanguagePacks();
  }).catch(error => {
    const reporter = (window as Window & { __NOWEN_REPORT_BOOT_ERROR__?: (source: string, error: unknown, fatal: boolean) => void }).__NOWEN_REPORT_BOOT_ERROR__;
    reporter?.("startup-i18n", error, true);
    console.error("[boot] startup failed", error);
  });
}
