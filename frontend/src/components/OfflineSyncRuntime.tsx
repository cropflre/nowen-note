import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { WORKSPACE_REFRESH_APPLIED_EVENT } from "@/lib/workspaceRefreshBridge";
import { installOfflineAttachmentRecoveryCapture } from "@/lib/offlineAttachmentRecovery";
import { useNetworkStatus } from "@/hooks/useNetworkStatus";
import { useOfflineQueue } from "@/hooks/useOfflineQueue";
import { toast } from "@/lib/toast";
import { needsAttention, openUnsentEdits, unsentEditReasonCode } from "@/lib/unsentEdits";
import { useAppActions, useAppStateRef } from "@/store/AppContext";
import { isAndroidNativeRuntime } from "@/lib/mobileLocalMode";
import { realtime } from "@/lib/realtime";
import { listUnsentCollab } from "@/lib/yjsUnsentNotes";
import { KNOWLEDGE_TREE_SNAPSHOT_REFRESHED, MOBILE_SYNC_APPLIED_EVENT } from "@/lib/mobileSyncStatus";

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
  useRefusedEditsNotice();

  useEffect(() => installOfflineAttachmentRecoveryCapture(), []);

  useEffect(() => {
    // 每次连上服务器，都把协同写下却没送出的修改补送一遍。补送要用到编辑器那一套，没有要送的就不取。
    const deliver = () => {
      const userId = realtime.getSelfUserId();
      if (!userId || !listUnsentCollab().length) return;
      import("@/lib/yjsUnsentDelivery")
        .then(({ deliverUnsentCollab }) => deliverUnsentCollab({ userId, username: "" }, actions.updateNoteInList))
        .catch((error) => console.warn("[OfflineSyncRuntime] deliver unsent collaborative edits failed:", error));
    };
    if (realtime.isOpen()) deliver();
    return realtime.on("connected", deliver);
  }, [actions]);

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

/** 有修改被服务器拒绝时说一次并给出处理入口；同一条因同样的原因不重复说，上次没处理的重新打开时再说一次。 */
function useRefusedEditsNotice() {
  const { t } = useTranslation();
  const queue = useOfflineQueue();
  const told = useRef(new Map<string, string | null>());
  useEffect(() => {
    const refused = queue.filter(needsAttention);
    const news = refused.some((item) => told.current.get(item.id) !== unsentEditReasonCode(item));
    for (const id of told.current.keys()) if (!queue.some((item) => item.id === id)) told.current.delete(id);
    for (const item of refused) told.current.set(item.id, unsentEditReasonCode(item));
    if (news) toast.error(t("unsentEdits.someStopped", { count: refused.length }), 10_000, { label: t("unsentEdits.view"), onClick: openUnsentEdits });
  }, [queue, t]);
}

export default function OfflineSyncRuntime() {
  if (isAndroidNativeRuntime()) return <NativeSyncRefresh />;
  return <ServerOfflineSyncRuntime />;
}

/** 数据接连到来时两次刷新的最短间隔，以及最多等列表读多久（离开列表时加载状态可能一直停在那里）。 */
const REFRESH_GAP_MS = 2_000;
const LIST_READ_LIMIT_MS = 15_000;

function NativeSyncRefresh() {
  const actions = useAppActions();
  const stateRef = useAppStateRef();
  useEffect(() => {
    const refreshNow = () => {
      actions.refreshNotes({ treeNotified: true });
      actions.refreshNotebooks();
      window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", { detail: { reason: "native-sync" } }));
      void api.getTags().then(actions.setTags).catch((error) => {
        console.warn("[OfflineSyncRuntime] refresh tags after native sync failed:", error);
      });
    };
    let timer: ReturnType<typeof setTimeout> | undefined, refreshedAt = 0, readAt = 0;
    /**
     * 首次同步每落一页就通知一次。大库读一次列表要几秒，没读完又刷新会让前一次作废，列表就一直空着；
     * 所以等上一次读完再过一会儿才刷新，期间到来的合并成一次。
     */
    const refresh = () => {
      clearTimeout(timer);
      timer = undefined;
      const now = Date.now(), reading = stateRef.current.isLoading && now - refreshedAt < LIST_READ_LIMIT_MS;
      if (reading) readAt = now;
      if (!reading && now - Math.max(refreshedAt, readAt) >= REFRESH_GAP_MS) {
        refreshedAt = now;
        refreshNow();
      } else timer = setTimeout(refresh, reading ? 250 : REFRESH_GAP_MS);
    };
    // 目录晚到时权限或密码可能变了，列表要按新目录重新过滤。
    const onTreeChanged = (event: Event) => {
      if ((event as CustomEvent<{ reason?: string } | null>).detail?.reason === KNOWLEDGE_TREE_SNAPSHOT_REFRESHED) {
        actions.refreshNotes({ treeNotified: true });
      }
    };
    window.addEventListener(MOBILE_SYNC_APPLIED_EVENT, refresh);
    window.addEventListener("nowen:knowledge-tree-changed", onTreeChanged);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(MOBILE_SYNC_APPLIED_EVENT, refresh);
      window.removeEventListener("nowen:knowledge-tree-changed", onTreeChanged);
    };
  }, [actions, stateRef]);
  return null;
}
