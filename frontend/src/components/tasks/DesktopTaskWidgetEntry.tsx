import { changeAppLanguage } from "@/i18n";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCurrentWorkspace, getServerUrl, SERVER_URL_CHANGED_EVENT } from "@/lib/api.impl";
import { getAccessToken, isSameAuthSession } from "@/lib/authSession";
import { getDesktopTaskWidgetBridge } from "@/lib/desktopBridge";
import { installDesktopNativeHttpBridge } from "@/lib/desktopNativeHttpBridge";
import { realtime } from "@/lib/realtime";
import { setServerTransportEndpoint } from "@/lib/serverEndpointState";
import { getConfiguredApiBaseUrl, normalizeServerBaseUrl } from "@/lib/serverUrl";
import { installUgreenCredentialedFetch } from "@/lib/ugreenRemoteAccess";
import DesktopTaskWidget from "./DesktopTaskWidget";

type WidgetSession = { workspace: string; pinned: boolean };

export default function DesktopTaskWidgetEntry() {
  const { t } = useTranslation();
  const widgetBridge = getDesktopTaskWidgetBridge();
  const bridge = widgetBridge && "getState" in widgetBridge ? widgetBridge : null;
  const [session, setSession] = useState<WidgetSession | "closed" | null>(null);

  useEffect(() => {
    if (!bridge) return;
    const token = getAccessToken();
    const server = getServerUrl();
    let active = true;

    function endSession() {
      if (!active) return;
      active = false;
      realtime.disconnect();
      setSession("closed");
      void bridge?.close().catch(() => {});
    }

    function checkSession() {
      const currentToken = getAccessToken();
      if (!token || !currentToken || !isSameAuthSession(token, currentToken) || server !== getServerUrl()) {
        endSession();
        return false;
      }
      return active;
    }

    function onStorage(event: StorageEvent) {
      if (event.key === null || event.key === "nowen-logout-broadcast" || event.key === "nowen-auth-changed") {
        endSession();
      } else if (checkSession() && event.key === "nowen-current-workspace") {
        setSession((previous) => previous && previous !== "closed"
          ? { ...previous, workspace: getCurrentWorkspace() }
          : previous);
      } else if (active && event.key === "i18nextLng" && event.newValue) {
        void changeAppLanguage(event.newValue).catch(error => console.warn("[i18n] window language switch failed", error));
      }
    }

    window.addEventListener("storage", onStorage);
    window.addEventListener("nowen:token-changed", checkSession);
    window.addEventListener(SERVER_URL_CHANGED_EVENT, endSession);
    if (checkSession()) {
      installUgreenCredentialedFetch();
      installDesktopNativeHttpBridge();
      void bridge.getState().then((state) => {
        if (!checkSession()) return;
        if (!state.ok) {
          endSession();
          return;
        }
        // 已验证的局域网连接只保存在主窗内存中，小窗需要沿用打开时的同一个端点。
        if (server && state.apiBaseUrl !== getConfiguredApiBaseUrl(server)) {
          const endpoint = normalizeServerBaseUrl(state.apiBaseUrl);
          if (endpoint) setServerTransportEndpoint(server, endpoint);
        }
        realtime.connect();
        setSession({ workspace: getCurrentWorkspace(), pinned: state.alwaysOnTop });
      }).catch(endSession);
    }
    return () => {
      active = false;
      realtime.disconnect();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("nowen:token-changed", checkSession);
      window.removeEventListener(SERVER_URL_CHANGED_EVENT, endSession);
    };
  }, [bridge]);

  if (!bridge || !session || session === "closed") {
    const closing = !bridge || session === "closed";
    return (
      <main className="flex h-dvh items-center justify-center bg-app-bg px-5 text-center text-sm text-tx-secondary">
        <p role="status">{t(closing ? "tasks.desktopWidget.scopeChanged" : "common.loading")}</p>
      </main>
    );
  }

  return (
    <DesktopTaskWidget
      key={session.workspace}
      initialPinned={session.pinned}
      onPinChange={async (enabled) => {
        const result = await bridge.setAlwaysOnTop(enabled);
        if (!result.ok) throw new Error(t("tasks.desktopWidget.pinFailed"));
        setSession((previous) => previous && previous !== "closed"
          ? { ...previous, pinned: result.alwaysOnTop }
          : previous);
        return result.alwaysOnTop;
      }}
      onClose={() => { void bridge.close().catch(() => {}); }}
    />
  );
}
