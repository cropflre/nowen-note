import { useEffect } from "react";
import { api } from "@/lib/api";
import { WORKSPACE_REFRESH_APPLIED_EVENT } from "@/lib/workspaceRefreshBridge";
import { installOfflineAttachmentRecoveryCapture } from "@/lib/offlineAttachmentRecovery";
import { useNetworkStatus } from "@/hooks/useNetworkStatus";
import { useAppActions } from "@/store/AppContext";
import { isAndroidNativeRuntime } from "@/lib/mobileLocalMode";
import { MOBILE_SYNC_APPLIED_EVENT } from "@/lib/mobileSyncStatus";

/**
 * Web / Electron 使用的旧离线队列 Runtime。
 *
 * Android Native 无论是设备本地模式还是已登录账号，都由
 * mobileLocalFirstRuntime + Native SQLite + MobileSyncEngine 管理持久化/同步。
 * Android 再挂载这里会产生第二套 /health 探测、syncNow() 和附件恢复链路，
 * 导致重复请求、状态竞争以及“本地模式仍在访问服务器”的噪声。
 */
function ServerOfflineSyncRuntime() {
  const actions = useAppActions();
  useNetworkStatus({ signalRecovery: false });

  useEffect(() => installOfflineAttachmentRecoveryCapture(), []);

  useEffect(() => {
    const handleSnapshot = (event: Event) => {
      const { treeNotified } = (event as CustomEvent<{ treeNotified?: boolean }>).detail ?? {};
      actions.refreshNotes({ treeNotified });
      actions.refreshNotebooks();
      api.getTags().then(actions.setTags).catch((error) => {
        console.warn("[OfflineSyncRuntime] refresh tags after sync failed:", error);
      });
    };
    window.addEventListener(WORKSPACE_REFRESH_APPLIED_EVENT, handleSnapshot);
    return () => window.removeEventListener(WORKSPACE_REFRESH_APPLIED_EVENT, handleSnapshot);
  }, [actions]);

  return null;
}

export default function OfflineSyncRuntime() {
  if (isAndroidNativeRuntime()) return <NativeSyncRefresh />;
  return <ServerOfflineSyncRuntime />;
}

function NativeSyncRefresh() {
  const actions = useAppActions();
  useEffect(() => {
    const refresh = () => {
      actions.refreshNotes({ treeNotified: true });
      actions.refreshNotebooks();
      window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", { detail: { reason: "native-sync" } }));
      void api.getTags().then(actions.setTags).catch((error) => {
        console.warn("[OfflineSyncRuntime] refresh tags after native sync failed:", error);
      });
    };
    window.addEventListener(MOBILE_SYNC_APPLIED_EVENT, refresh);
    return () => window.removeEventListener(MOBILE_SYNC_APPLIED_EVENT, refresh);
  }, [actions]);
  return null;
}
