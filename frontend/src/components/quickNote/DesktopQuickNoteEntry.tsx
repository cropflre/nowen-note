import { changeAppLanguage } from "@/i18n";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getServerUrl, SERVER_URL_CHANGED_EVENT } from "@/lib/api.impl";
import { getAccessToken, isSameAuthSession } from "@/lib/authSession";
import { getDesktopQuickNoteBridge } from "@/lib/desktopBridge";
import { installDesktopNativeHttpBridge } from "@/lib/desktopNativeHttpBridge";
import { setServerTransportEndpoint } from "@/lib/serverEndpointState";
import { getConfiguredApiBaseUrl, normalizeServerBaseUrl } from "@/lib/serverUrl";
import { installUgreenCredentialedFetch } from "@/lib/ugreenRemoteAccess";
import DesktopQuickNoteWidget from "./DesktopQuickNoteWidget";

type QuickNoteSession = {
  pinned: boolean;
  defaultNotebookId: string;
};

export default function DesktopQuickNoteEntry() {
  const { t } = useTranslation();
  const rawBridge = getDesktopQuickNoteBridge();
  const bridge = rawBridge && "getState" in rawBridge ? rawBridge : null;
  const [session, setSession] = useState<QuickNoteSession | "closed" | "unauthenticated" | null>(null);

  useEffect(() => {
    if (!bridge) return;
    const token = getAccessToken();
    const server = getServerUrl();
    let active = true;

    function endSession() {
      if (!active) return;
      active = false;
      setSession("closed");
      void bridge?.close().catch(() => {});
    }

    function checkSession() {
      const currentToken = getAccessToken();
      if (!token || !currentToken || !isSameAuthSession(token, currentToken) || server !== getServerUrl()) {
        return false;
      }
      return active;
    }

    function onStorage(event: StorageEvent) {
      if (event.key === null || event.key === "nowen-logout-broadcast" || event.key === "nowen-auth-changed") {
        endSession();
      } else if (active && event.key === "i18nextLng" && event.newValue) {
        void changeAppLanguage(event.newValue).catch(error => console.warn("[i18n] window language switch failed", error));
      }
    }

    window.addEventListener("storage", onStorage);
    window.addEventListener(SERVER_URL_CHANGED_EVENT, endSession);

    if (!token) {
      setSession("unauthenticated");
    } else if (checkSession()) {
      installUgreenCredentialedFetch();
      installDesktopNativeHttpBridge();
      void bridge.getState().then((state) => {
        if (!checkSession()) return;
        if (!state.ok) {
          endSession();
          return;
        }
        if (server && state.apiBaseUrl !== getConfiguredApiBaseUrl(server)) {
          const endpoint = normalizeServerBaseUrl(state.apiBaseUrl);
          if (endpoint) setServerTransportEndpoint(server, endpoint);
        }
        setSession({
          pinned: state.alwaysOnTop,
          defaultNotebookId: state.defaultNotebookId || "",
        });
      }).catch(endSession);
    }

    return () => {
      active = false;
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(SERVER_URL_CHANGED_EVENT, endSession);
    };
  }, [bridge]);

  if (!bridge || !session || session === "closed" || session === "unauthenticated") {
    return (
      <main className="flex h-dvh flex-col items-center justify-center gap-3 bg-app-bg px-5 text-center text-sm text-tx-secondary">
        <p role="status">
          {session === "unauthenticated"
            ? t("quickNote.loginRequired", { defaultValue: "请先在主窗口登录后再使用快速笔记。" })
            : t(session === "closed" ? "tasks.desktopWidget.scopeChanged" : "common.loading")}
        </p>
        {session === "unauthenticated" && bridge && (
          <button
            type="button"
            onClick={() => void bridge.openInMain("")}
            className="rounded-lg bg-accent-primary px-3 py-1.5 text-xs font-medium text-white"
          >
            {t("quickNote.openMainWindow", { defaultValue: "打开主窗口登录" })}
          </button>
        )}
      </main>
    );
  }

  return (
    <DesktopQuickNoteWidget
      bridge={bridge}
      initialPinned={session.pinned}
      defaultNotebookId={session.defaultNotebookId}
    />
  );
}
