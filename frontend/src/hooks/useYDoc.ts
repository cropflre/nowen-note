/**
 * Phase 3: useYDoc —— 按 noteId 绑定一个 Y.Doc Provider
 *
 * 除了编辑器装配状态，本 hook 还把 provider 的持久化状态映射到现有
 * SyncIndicator：只有收到服务端 y:ack 后才显示“已保存”。
 */

import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import {
  NowenYjsProvider,
  type ProviderDurabilityState,
  type ProviderStatus,
  type ProviderUser,
} from "@/lib/yjsProvider";
import { realtime } from "@/lib/realtime";
import { isNoteSaving } from "@/lib/noteSaves";
import { hasUnsentText, subscribe } from "@/lib/offlineQueue";
import { deliverUnsentCollab } from "@/lib/yjsUnsentDelivery";
import { useAppActions } from "@/store/AppContext";

export interface UseYDocOptions {
  noteId: string | null;
  user: ProviderUser | null;
  /** 是否启用 CRDT 协同（false 时返回空 doc/provider，不建立连接） */
  enabled: boolean;
  /** 是否把每次 durability/status 抖动同步到本 hook 的 React state。仅关心 doc/synced 的父容器可关闭以避免每次按键整树重渲染。 */
  trackDurabilityState?: boolean;
}

const IDLE_DURABILITY: ProviderDurabilityState = {
  status: "idle",
  pendingCount: 0,
  dirty: false,
  lastPersistedAt: null,
  errorCode: null,
};

export interface UseYDocResult {
  /** 可以接到编辑器上的共享文档；服务器还没回应、本机又没有未送出的修改时为空。 */
  doc: Y.Doc | null;
  provider: NowenYjsProvider | null;
  status: ProviderStatus | "idle";
  /** 是否已完成初次 sync（可开始绑定编辑器） */
  synced: boolean;
  /** 当前正文是否已经收到服务端持久化确认 */
  durability: ProviderDurabilityState;
}

export function useYDoc({ noteId, user, enabled, trackDurabilityState = true }: UseYDocOptions): UseYDocResult {
  const actions = useAppActions();
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const trackDurabilityStateRef = useRef(trackDurabilityState);
  trackDurabilityStateRef.current = trackDurabilityState;

  const [state, setState] = useState<UseYDocResult>({
    doc: null,
    provider: null,
    status: "idle",
    synced: false,
    durability: IDLE_DURABILITY,
  });

  const currentRef = useRef<{ doc: Y.Doc; provider: NowenYjsProvider } | null>(null);
  const [queueChecks, setQueueChecks] = useState(0);

  useEffect(() => {
    // 普通保存里还有这篇没送到的字：送到以后再连，免得同一处修改从两条路各到一次。
    const queued = enabled && !!noteId && hasUnsentText(noteId);
    if (!enabled || !noteId || !user || queued) {
      if (currentRef.current) {
        try { currentRef.current.provider.destroy(); } catch {}
        try { currentRef.current.doc.destroy(); } catch {}
        currentRef.current = null;
      }
      setState({
        doc: null,
        provider: null,
        status: "idle",
        synced: false,
        durability: IDLE_DURABILITY,
      });
      return queued ? subscribe(() => { if (!hasUnsentText(noteId)) setQueueChecks((checks) => checks + 1); }) : undefined;
    }

    realtime.connect();

    const doc = new Y.Doc();
    const provider = new NowenYjsProvider(noteId, user, doc);
    currentRef.current = { doc, provider };

    const currentStatus = provider.getStatus();
    const initialSynced = currentStatus === "synced";
    const initialDurability = provider.getDurabilityState();
    // Imported Markdown already has a reliable REST payload. Do not expose a half-initialized
    // Y.Doc to CodeMirror: an empty Y.Text bound before server + IndexedDB recovery completes can
    // replace the visible note with an empty collaborative update.
    setState({
      doc: initialSynced ? doc : null,
      provider,
      status: currentStatus,
      synced: initialSynced,
      durability: initialDurability,
    });

    let lastReportedSyncStatus: "saving" | "queued" | "saved" | "error" | null = null;
    const applyDurability = (durability: ProviderDurabilityState) => {
      if (trackDurabilityStateRef.current) {
        setState((prev) =>
          prev.provider === provider ? { ...prev, durability } : prev,
        );
      }

      const currentActions = actionsRef.current;
      switch (durability.status) {
        case "saving":
          if (lastReportedSyncStatus !== "saving") {
            lastReportedSyncStatus = "saving";
            currentActions.setSyncStatus("saving");
          }
          break;
        case "local":
          if (lastReportedSyncStatus !== "queued") {
            lastReportedSyncStatus = "queued";
            currentActions.setSyncStatus("queued");
          }
          break;
        case "saved":
          // 接上共享文档以前写的字走普通保存，那边还没送到就不能说已经保存。
          if (isNoteSaving(noteId) || hasUnsentText(noteId)) break;
          if (lastReportedSyncStatus !== "saved") {
            lastReportedSyncStatus = "saved";
            currentActions.setSyncStatus("saved");
          }
          if (durability.lastPersistedAt) {
            currentActions.setLastSynced(durability.lastPersistedAt);
          }
          break;
        case "error":
          if (lastReportedSyncStatus !== "error") {
            lastReportedSyncStatus = "error";
            currentActions.setSyncStatus("error");
          }
          break;
        case "idle":
          break;
      }
    };

    const offStatus = provider.on("status", (status: ProviderStatus) => {
      if (trackDurabilityStateRef.current) {
        setState((prev) =>
          prev.provider === provider ? { ...prev, status } : prev,
        );
      }
      if (status === "disconnected" && provider.getDurabilityState().dirty) {
        lastReportedSyncStatus = "queued";
        actionsRef.current.setSyncStatus("queued");
      }
    });
    const offSynced = provider.on("synced", () => {
      setState((prev) =>
        prev.provider === provider
          ? { ...prev, doc, status: "synced", synced: true }
          : prev,
      );
    });
    // 服务器没有回应，本机却留着没送出的修改：先接上本机这份，才看得到自己写过的字。
    const offRestored = provider.on("restored", () => {
      setState((prev) => prev.provider === provider ? { ...prev, doc } : prev);
    });
    const offDurability = provider.on("durability", applyDurability);

    return () => {
      offStatus();
      offSynced();
      offRestored();
      offDurability();
      const unsettled = provider.hasUnsettledText();
      try { provider.destroy(); } catch {}
      try { doc.destroy(); } catch {}
      if (currentRef.current?.provider === provider) currentRef.current = null;
      if (unsettled) void deliverUnsentCollab(user, actionsRef.current.updateNoteInList);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId, enabled, user?.userId, user?.username, queueChecks]);

  return state;
}
