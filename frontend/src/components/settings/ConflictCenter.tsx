import { getQueueLength } from "@/lib/offlineQueue";
import { formatAppDateTime } from "@/lib/dateTime";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  GitCompare,
  History,
  Loader2,
  Merge,
  RotateCcw,
} from "lucide-react";
import {
  applyKnowledgeTreeRepair,
  fetchConflictDetail,
  exportSyncScope,
  fetchKnowledgeTreeRepairBackup,
  fetchConflicts,
  fetchResolvedConflicts,
  forkConflict,
  hasNativeSyncLocalAdminAdapter,
  previewKnowledgeTreeRepair,
  reopenConflict,
  resolveConflict,
  SYNC_CONFLICT_ENTITY_TYPES,
  triggerSyncNow,
  type ConflictDetail,
  type ConflictSummary,
  type RecoverySummary,
  type ResolvedConflictSummary,
} from "@/lib/syncLocalApi";
import { buildAutomaticConflictMerge } from "@/lib/syncConflictAutoMerge";
import { isProtectedNotePayload } from "@/lib/encryptedNotes/blockDocument";
import { getKnowledgeTreeExpansionScope } from "@/lib/knowledgeTreeExpansion";
import { knowledgeTreeApi } from "@/lib/knowledgeTreeApi";
import { MOBILE_SYNC_STATUS_CHANGED_EVENT } from "@/lib/mobileSyncStatus";
import { DESKTOP_SYNC_CHANGED_EVENT, notifyDesktopSyncChanged } from "@/lib/desktopSyncEvents";
import { downloadBlob } from "@/lib/mindmapExport";
import { isAndroidNative, saveBlobToSystemFile } from "@/lib/nativeImageSave";
import { TREE_CONFLICT_FIELDS, canSafelyChooseTreeSide, isTreeConflict, isTreeLifecycleConflict, treeConflictAvailability } from "@/lib/syncTreeConflictPresentation";

type TreeRepairStrategy = "keep-local" | "keep-remote";
type TreeRepairPreview = Awaited<ReturnType<typeof previewKnowledgeTreeRepair>> & { blocked?: string };

function canResolveTreeLifecycle(detail: ConflictDetail, strategy: TreeRepairStrategy): boolean {
  return canSafelyChooseTreeSide(detail) &&
    Boolean(detail.local?.lifecycle || (strategy === "keep-remote" && detail.remote?.__delete)) &&
    !(strategy === "keep-local" && detail.remote?.__delete);
}

const HISTORY_PAGE_SIZE = 20;

/**
 * 冲突中心（Phase 5 + Phase 7）。
 *
 * 设计前提：正文冲突绝不能自动生成大量"xxx 冲突副本"污染知识树。
 * 因此两个版本都留在冲突台账里，由用户在这里显式选择：
 *
 *   保留本机 / 保留服务器 / 手动合并
 *
 * 另外提供"另存为新笔记"作为出口——只有用户主动点击才会产生新条目。
 * 解决后三方内容仍然保留，选错了还能回来取。
 */
const INITIAL_VISIBLE_CONFLICTS = 30;
const CONFLICT_LOAD_MORE_STEP = 50;
const TREE_PREVIEW_INITIAL_ROWS = 30;

const conflictScope = (item: ConflictSummary) => item.scopeKey || "personal";
const isFrozenConflict = (item: ConflictSummary) => item.scopeDisposition !== undefined
  && item.scopeDisposition !== "personal" && item.scopeDisposition !== "active";

export function ConflictCenter({
  queueBlocked,
  deviceId,
  onResolved,
}: {
  deviceId: string | null;
  queueBlocked?: boolean;
  onResolved?: () => void;
}) {
  const {t}=useTranslation();
  const [allItems, setItems] = useState<ConflictSummary[]>([]);
  const [recovery, setRecovery] = useState<RecoverySummary | undefined>();
  const [selectedScope, setSelectedScope] = useState("personal");
  const scopeKeys = ["personal", ...new Set(allItems.filter((item) =>
    conflictScope(item) !== "personal" && !isFrozenConflict(item)).map(conflictScope))];
  const currentScope = scopeKeys.includes(selectedScope) ? selectedScope : "personal";
  const scopedItems = allItems.filter((item) => conflictScope(item) === currentScope && !isFrozenConflict(item));
  // Folder batch repair is intentionally personal-only. Team tree records remain exportable.
  const otherScopeTreeItems = currentScope === "personal" ? [] : scopedItems.filter((item) => isTreeConflict(item.entityType));
  const items = currentScope === "personal" ? scopedItems : scopedItems.filter((item) => !isTreeConflict(item.entityType));
  const frozenScopes = recovery?.scopes.filter((scope) => scope.frozen) ?? [];
  const scopeLabel = (scopeKey: string) => scopeKey === "personal" ? t("conflictCenter.scopePersonal")
    : recovery?.scopes.find((scope) => scope.scopeKey === scopeKey)?.workspaceName || scopeKey;
  const [visibleCounts, setVisibleCounts] = useState<{ other: number; tree: number }>({
    other: INITIAL_VISIBLE_CONFLICTS,
    tree: INITIAL_VISIBLE_CONFLICTS,
  });
  const [historyItems, setHistoryItems] = useState<ResolvedConflictSummary[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyEntityType, setHistoryEntityType] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<ConflictDetail | null>(null);
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<{ id: string; message: string } | null>(null);
  const detailRequestRef = useRef(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const reloadRequestRef = useRef(0);
  const [repairBackup, setRepairBackup] = useState<{ id: string; scope: string } | null>(null);

  const treeNameScope = getKnowledgeTreeExpansionScope();
  const [treeNameSnapshot, setTreeNameSnapshot] = useState<{ scope: string; names: Map<string, string> } | null>(null);
  const treeNames = treeNameSnapshot?.scope === treeNameScope ? treeNameSnapshot.names : new Map<string, string>();
  const [treePreviewLoading, setTreePreviewLoading] = useState(false);
  const [treePreview, setTreePreview] = useState<{
    strategy: TreeRepairStrategy;
    ids: string[];
    scope: string;
    preview: TreeRepairPreview;
  } | null>(null);
  const treeItems = items.filter((item) => isTreeConflict(item.entityType));
  const otherItems = items.filter((item) => !isTreeConflict(item.entityType));
  const ordinaryResolvableItems = otherItems.filter((item) => item.entityType !== "attachment_organization");
  const hasExplicitSelection = selectedIds.size > 0;
  const bulkTargets = hasExplicitSelection
    ? ordinaryResolvableItems.filter((item) => selectedIds.has(item.id))
    : ordinaryResolvableItems;
  const selectedTreeIds = treeItems.filter((item) => selectedIds.has(item.id)).map((item) => item.id);
  const treeActionIds = selectedTreeIds.length > 0 ? selectedTreeIds : treeItems.map((item) => item.id);
  const attachmentCount = selectedIds.size - ordinaryResolvableItems.filter((item) => selectedIds.has(item.id)).length - selectedTreeIds.length;

  useEffect(() => {
    if (![...allItems, ...historyItems].some((item) => isTreeConflict(item.entityType))) return;
    let active = true;
    const scope = treeNameScope;
    void knowledgeTreeApi.list(true).then(({ nodes }) => {
      if (active && scope === getKnowledgeTreeExpansionScope()) {
        setTreeNameSnapshot({ scope, names: new Map(nodes.map((node) => [node.id, node.title])) });
      }
    }).catch(() => {
      if (active) setTreeNameSnapshot(null);
    });
    return () => { active = false; };
  }, [allItems, historyItems, treeNameScope]);

  const conflictTitle = (item: ConflictSummary) => (
    item.localTitle || item.remoteTitle || (isTreeConflict(item.entityType)
      ? treeNames.get(item.entityId) || t("treeConflict.untitled")
      : item.entityId)
  );

  const reload = useCallback(async (quiet = false) => {
    const requestId = ++reloadRequestRef.current;
    const scope = getOfflineQueueStorageKey();
    const isCurrent = () => requestId === reloadRequestRef.current && scope === getOfflineQueueStorageKey();
    if (!quiet) setLoading(true);
    setTreePreview(null);
    try {
      const [result, history] = await Promise.all([
        fetchConflicts(),
        fetchResolvedConflicts({
          limit: HISTORY_PAGE_SIZE,
          offset: 0,
          entityType: historyEntityType || undefined,
        }),
      ]);
      if (!isCurrent()) return;
      setItems(result.items);
      setRecovery(result.recovery);
      setHistoryItems(history.items);
      setHistoryTotal(history.total);
      const availableIds = new Set(result.items.filter((item) => !isFrozenConflict(item)).map((item) => item.id));
      setSelectedIds((current) => new Set(
        [...current].filter((id) => availableIds.has(id)),
      ));
      return result.items;
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [historyEntityType]);

  useEffect(() => {
    void reload();
    const scope = getOfflineQueueStorageKey();
    const onMobileSyncStatus = () => {
      if (hasNativeSyncLocalAdminAdapter() && scope === getOfflineQueueStorageKey()) {
        setNotice(null);
        void reload(true);
      }
    };
    const onDesktopSyncChanged = () => {
      if (scope === getOfflineQueueStorageKey()) {
        void reload(true);
      }
    };
    window.addEventListener(MOBILE_SYNC_STATUS_CHANGED_EVENT, onMobileSyncStatus);
    window.addEventListener(DESKTOP_SYNC_CHANGED_EVENT, onDesktopSyncChanged);
    return () => {
      ++reloadRequestRef.current;
      window.removeEventListener(MOBILE_SYNC_STATUS_CHANGED_EVENT, onMobileSyncStatus);
      window.removeEventListener(DESKTOP_SYNC_CHANGED_EVENT, onDesktopSyncChanged);
    };
  }, [reload]);

  const changeScope = (scope: string) => {
    setSelectedScope(scope);
    setSelectedIds(new Set());
    ++detailRequestRef.current;
    setSelected(null);
    setDetailLoadingId(null);
    setDetailError(null);
    setTreePreview(null);
    setError(null);
  };

  const exportRecoveryScope = async (scopeKey: string) => {
    const requestScope = getOfflineQueueStorageKey();
    setBusy(true);
    setError(null);
    try {
      const payload = await exportSyncScope(scopeKey);
      if (requestScope !== getOfflineQueueStorageKey()) return;
      const fileName = `nowen-sync-recovery-${scopeKey.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`;
      const mimeType = "application/json";
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: mimeType });
      if (isAndroidNative()) await saveBlobToSystemFile({ blob, fileName, mimeType });
      else downloadBlob(blob, fileName);
      setNotice(t("conflictCenter.recoveryExported"));
    } catch (err) {
      setError(t("treeConflict.exportFailed", { reason: err instanceof Error ? err.message : String(err) }));
    } finally { setBusy(false); }
  };

  const openDetail = async (id: string) => {
    const requestId = ++detailRequestRef.current;
    setError(null);
    setDetailError(null);
    setDetailLoadingId(id);
    setSelected(null);
    setTreePreview(null);
    try {
      const detail = await fetchConflictDetail(id);
      if (requestId === detailRequestRef.current) setSelected(detail);
    } catch (err) {
      if (requestId === detailRequestRef.current) {
        setDetailError({ id, message: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      if (requestId === detailRequestRef.current) setDetailLoadingId(null);
    }
  };

  const handleTreePreview = async (strategy: TreeRepairStrategy, ids: string[]) => {
    if (currentScope !== "personal" || ids.some((id) => !treeItems.some((item) => item.id === id))) return;
    const scope = getOfflineQueueStorageKey();
    setBusy(true);
    setTreePreviewLoading(true);
    setError(null);
    setNotice(null);
    setWarning(null);
    setTreePreview(null);
    try {
      if (getQueueLength() > 0) throw new Error(t("treeConflict.pendingOfflineWrites"));
      const preview = await previewKnowledgeTreeRepair(strategy, ids);
      if (scope === getOfflineQueueStorageKey()) {
        setTreePreview({ strategy, ids, scope, preview });
      }
    } catch (err) {
      if (scope === getOfflineQueueStorageKey()) {
        setTreePreview({
          strategy,
          ids,
          scope,
          preview: { token: "", changes: [], blocked: err instanceof Error ? err.message : String(err) },
        });
      }
    } finally {
      setTreePreviewLoading(false);
      setBusy(false);
    }
  };

  const requestTreeSync = async () => {
    const result = await triggerSyncNow();
    if (!result.engineRunning || result.status?.state === "error" || result.status?.state === "offline") {
      throw new Error(result.status?.lastError || result.message || t("treeConflict.syncUnavailable"));
    }
  };

  const handleTreeRepair = async () => {
    if (!treePreview?.preview.token || treePreview.preview.blocked ||
        treePreview.scope !== getOfflineQueueStorageKey()) return;
    setBusy(true);
    setError(null);
    setTreePreview(null);
    try {
      if (getQueueLength() > 0) throw new Error(t("treeConflict.pendingOfflineWrites"));
      const result = await applyKnowledgeTreeRepair(treePreview.strategy, treePreview.ids, treePreview.preview.token);
      if (treePreview.scope !== getOfflineQueueStorageKey()) return;
      setSelected(null);
      if (result.backupId && hasNativeSyncLocalAdminAdapter()) {
        setRepairBackup({ id: result.backupId, scope: treePreview.scope });
      }
      const backupNotice = result.backupId
        ? ` ${t(hasNativeSyncLocalAdminAdapter() ? "treeConflict.backupSaved" : "treeConflict.desktopBackupSaved", {
            id: result.backupFilename || result.backupId,
            data: t("settings.dataManagement"),
            restore: t("dataManager.overview.restore"),
          })}`
        : "";
      const repairNotice = t(treePreview.strategy === "keep-remote" ? "treeConflict.repaired" : "treeConflict.localQueued", {
        count: result.resolved,
      });
      setNotice(repairNotice + backupNotice);
      notifyDesktopSyncChanged({ refreshWorkspace: true, reason: "sync-conflict-repair" });
      try {
        await requestTreeSync();
        setWarning(t("treeConflict.verifyRequested"));
      } catch (err) {
        setWarning(t("treeConflict.syncFailed", { reason: err instanceof Error ? err.message : String(err) }));
      }
      const refreshed = await reload();
      if (refreshed) {
        const count = refreshed.filter((item) => isTreeConflict(item.entityType)).length;
        setNotice(`${repairNotice} ${t("treeConflict.remainingCount", { count })}${backupNotice}`);
      }
      onResolved?.();
    } catch (err) {
      if (treePreview.scope !== getOfflineQueueStorageKey()) return;
      setTreePreview({
        ...treePreview,
        preview: {
          ...treePreview.preview,
          token: "",
          blocked: t("treeConflict.repairFailed", { reason: err instanceof Error ? err.message : String(err) }),
        },
      });
    } finally {
      setBusy(false);
    }
  };

  const exportRepairBackup = async () => {
    if (!repairBackup || repairBackup.scope !== getOfflineQueueStorageKey()) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await fetchKnowledgeTreeRepairBackup(repairBackup.id);
      if (repairBackup.scope !== getOfflineQueueStorageKey()) return;
      const fileName = `nowen-tree-before-repair-${saved.id}.json`;
      const mimeType = "application/json";
      const blob = new Blob([JSON.stringify({ version: 1, ...saved }, null, 2)], { type: mimeType });
      if (isAndroidNative()) await saveBlobToSystemFile({ blob, fileName, mimeType });
      else downloadBlob(blob, fileName);
    } catch (err) {
      setError(t("treeConflict.exportFailed", { reason: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  };

  const handleTreeSync = async () => {
    setBusy(true);
    setTreePreview(null);
    setError(null);
    setNotice(null);
    setWarning(null);
    try {
      await requestTreeSync();
      setSelected(null);
      const refreshed = await reload();
      onResolved?.();
      if (refreshed) setNotice(t("treeConflict.syncRequested"));
    } catch (err) {
      setError(t("treeConflict.syncFailed", { reason: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  };

  const handleResolve = async (id: string, resolution: TreeRepairStrategy) => {
    if (!items.some((item) => item.id === id)) return;
    const isTree = items.some((item) => item.id === id && isTreeConflict(item.entityType));
    if (isTree) {
      const treeDetail = selected?.id === id ? selected : null;
      if (!treeDetail) {
        // 无需先手动点「查看」，直接点击「保留本机/保留云端」时自动判断是普通结构冲突还是生命周期冲突
        await handleTreePreview(resolution, [id]);
        return;
      }
      if (!isTreeLifecycleConflict(treeDetail)) {
        await handleTreePreview(resolution, [id]);
        return;
      }
      if (!canResolveTreeLifecycle(treeDetail, resolution)) {
        setDetailError({
          id,
          message: resolution === "keep-local" && treeDetail.remote?.__delete
            ? t("conflictCenter.treeRemoteDeleted")
            : t("conflictCenter.treeIncomplete"),
        });
        return;
      }
      if (getQueueLength() > 0) {
        setDetailError({ id, message: t("treeConflict.pendingOfflineWrites") });
        return;
      }
      if (!window.confirm(t(resolution === "keep-local"
        ? "treeConflict.confirmLifecycleLocal"
        : "treeConflict.confirmLifecycleRemote"))) return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    setWarning(null);
    try {
      await resolveConflict(id, { resolution, deviceId: deviceId ?? undefined });
      setSelected(null);
      await reload();
      notifyDesktopSyncChanged({ refreshWorkspace: true, reason: "sync-conflict-resolved" });
      setNotice(
        resolution === "keep-local"
          ? t("conflictCenter.keptLocal")
          : t("conflictCenter.keptRemote"),
      );
      onResolved?.();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isTree) setDetailError({ id, message });
      else setError(message);
    } finally {
      setBusy(false);
    }
  };

  const handleManualResolve = async (id: string, mergedPayload: Record<string, unknown>) => {
    if (!items.some((item) => item.id === id)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setWarning(null);
    try {
      await resolveConflict(id,{resolution:"manual",mergedPayload,deviceId:deviceId ?? undefined});
      setSelected(null);
      await reload();
      notifyDesktopSyncChanged({ refreshWorkspace: true, reason: "sync-conflict-manual" });
      setNotice(t("conflictCenter.manualSaved"));
      onResolved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  };

  const handleFork = async (id: string, side: "local" | "remote") => {
    if (!items.some((item) => item.id === id)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setWarning(null);
    try {
      await forkConflict(id, side, deviceId ?? undefined, true);
      setSelected(null);
      await reload();
      notifyDesktopSyncChanged({ refreshWorkspace: true, reason: "sync-conflict-fork" });
      setNotice(t("conflictCenter.bothSaved"));
      onResolved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const disableTreeSide = (id: string, strategy: TreeRepairStrategy) => {
    if (selected?.id !== id) return false;
    if (!isTreeLifecycleConflict(selected)) return false;
    return !canResolveTreeLifecycle(selected, strategy);
  };

  const allSelected = items.length > 0 && items.every((item) => selectedIds.has(item.id));

  const toggleAll = () => {
    setTreePreview(null);
    setSelectedIds(allSelected ? new Set() : new Set(items.map((item) => item.id)));
  };

  const toggleItem = (id: string) => {
    setTreePreview(null);
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBulkResolve = async (resolution: "keep-local" | "keep-remote") => {
    const targets = bulkTargets;
    if (targets.length === 0) return;

    const sourceLabel = resolution === "keep-local" ? t("conflictCenter.local") : t("conflictCenter.remote");
    const confirmed = window.confirm(
      t("conflictCenter.bulkConfirm", { count: targets.length, source: sourceLabel }),
    );
    if (!confirmed) return;

    setBusy(true);
    setError(null);
    setNotice(null);
    setWarning(null);
    const failed: string[] = [];
    let resolvedCount = 0;

    try {
      for (const item of targets) {
        try {
          await resolveConflict(item.id, {
            resolution,
            deviceId: deviceId ?? undefined,
          });
          resolvedCount += 1;
        } catch (reason) {
          const title = item.localTitle || item.remoteTitle || item.entityId;
          const message = reason instanceof Error ? reason.message : String(reason);
          failed.push(`${title}：${message}`);
        }
      }

      setSelected(null);
      await reload();
      if (resolvedCount > 0) {
        notifyDesktopSyncChanged({ refreshWorkspace: true, reason: "sync-conflict-bulk" });
        onResolved?.();
      }
      if (failed.length > 0) {
        setError(t("conflictCenter.bulkPartial", { done: resolvedCount, failed: failed.length, details: failed.join("；") }));
      } else {
        setNotice(t("conflictCenter.bulkDone", { count: resolvedCount, source: sourceLabel }));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAutomaticMerge = async () => {
    const targets = bulkTargets;
    if (targets.length === 0) return;

    const confirmed = window.confirm(
      t("conflictCenter.autoConfirm", { count: targets.length }),
    );
    if (!confirmed) return;

    setBusy(true);
    setError(null);
    setNotice(null);
    setWarning(null);
    const blocked: string[] = [];
    const failed: string[] = [];
    let mergedCount = 0;

    try {
      for (const item of targets) {
        const title = item.localTitle || item.remoteTitle || item.entityId;
        try {
          const detail = await fetchConflictDetail(item.id);
          const merged = buildAutomaticConflictMerge(detail);
          if (!merged.ok) {
            const reason = merged.reason === "missing-base"
              ? t("conflictCenter.missingBase")
              : merged.reason === "encrypted-content"
                ? t("conflictCenter.encryptedKeep")
                : merged.reason === "missing-side"
                  ? t("conflictCenter.missingSide")
                  : t("conflictCenter.overlap", { fields: merged.conflictFields.join("、") });
            blocked.push(`${title}（${reason}）`);
            continue;
          }

          await resolveConflict(item.id, {
            resolution: "manual",
            mergedPayload: merged.payload,
            deviceId: deviceId ?? undefined,
          });
          mergedCount += 1;
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : String(reason);
          failed.push(`${title}：${message}`);
        }
      }

      setSelected(null);
      await reload();
      if (mergedCount > 0) {
        notifyDesktopSyncChanged({ refreshWorkspace: true, reason: "sync-conflict-automerge" });
        onResolved?.();
      }

      if (blocked.length > 0) {
        const sample = blocked.slice(0, 3).join("；");
        const more = blocked.length > 3 ? t("conflictCenter.moreBlocked", { count: blocked.length - 3 }) : "";
        setWarning(t("conflictCenter.autoPartial", { done: mergedCount, blocked: blocked.length, sample, more }));
      } else if (failed.length === 0) {
        setNotice(t("conflictCenter.autoDone", { count: mergedCount }));
      }

      if (failed.length > 0) {
        setError(t("conflictCenter.autoFailed", { count: failed.length, details: failed.join("；") }));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleReopen = async (item: ResolvedConflictSummary) => {
    if (isFrozenConflict(item)) return;
    const title = conflictTitle(item);
    const confirmed = window.confirm(
      t("conflictCenter.reopenConfirm", { title }),
    );
    if (!confirmed) return;

    setBusy(true);
    setError(null);
    setNotice(null);
    setWarning(null);
    try {
      const result = await reopenConflict(item.id);
      setSelected(null);
      await reload();
      notifyDesktopSyncChanged({ refreshWorkspace: false, reason: "sync-conflict-reopen" });
      setNotice(result.reopened ? t("conflictCenter.reopened") : t("conflictCenter.alreadyOpen"));
      onResolved?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const handleLoadMoreHistory = async () => {
    if (historyLoadingMore || historyItems.length >= historyTotal) return;
    setHistoryLoadingMore(true);
    setError(null);
    try {
      const history = await fetchResolvedConflicts({
        limit: HISTORY_PAGE_SIZE,
        offset: historyItems.length,
        entityType: historyEntityType || undefined,
      });
      setHistoryItems((current) => {
        const byId = new Map(current.map((item) => [item.id, item]));
        for (const item of history.items) byId.set(item.id, item);
        return [...byId.values()];
      });
      setHistoryTotal(history.total);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setHistoryLoadingMore(false);
    }
  };

  if (loading) {
    return (
      <section className="space-y-2.5 rounded-2xl border border-app-border/80 bg-app-surface/80 p-4 backdrop-blur-md">
        <h3 className="text-sm font-semibold">{t("conflictCenter.title")}</h3>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
          {t("conflictCenter.checking")}
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-3.5" data-sync-conflict-center>
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-indigo-500/12 text-indigo-500 ring-1 ring-indigo-500/20">
          <GitCompare className="h-3.5 w-3.5" />
        </span>
        {t("conflictCenter.titleCount", { count: allItems.length })}
      </h3>
      {frozenScopes.length > 0 ? (
        <section className="space-y-2 rounded-2xl border border-amber-400/40 bg-amber-500/5 p-3 text-xs" data-frozen-conflicts>
          <h4 className="font-semibold">{t("conflictCenter.frozenHeading", { count: recovery?.frozenConflicts ?? 0 })}</h4>
          <p className="text-muted-foreground">{t("conflictCenter.frozenHint")}</p>
          {frozenScopes.map((scope) => <div key={scope.scopeKey} className="flex flex-wrap items-center justify-between gap-2">
            <span>{scopeLabel(scope.scopeKey)} · {t("conflictCenter.recoveryScopeCounts", { pending: scope.pendingMutations + scope.inflightMutations, conflicts: scope.conflictCount })}</span>
            <button type="button" disabled={busy} onClick={() => { void exportRecoveryScope(scope.scopeKey); }}
              className="rounded-lg border px-2.5 py-1 disabled:opacity-50">{t("conflictCenter.exportRecovery")}</button>
          </div>)}
        </section>
      ) : null}
      {scopeKeys.length > 1 || frozenScopes.length > 0 ? (
        <label className="flex items-center gap-2 text-xs">
          <span>{t("conflictCenter.scopeLabel")}</span>
          <select value={currentScope} disabled={busy} onChange={(event) => changeScope(event.target.value)}
            className="rounded-xl border border-app-border bg-background px-2.5 py-1.5">
            {scopeKeys.map((scopeKey) => <option key={scopeKey} value={scopeKey}>{scopeLabel(scopeKey)}</option>)}
          </select>
        </label>
      ) : null}
      {otherScopeTreeItems.length > 0 ? (
        <p className="rounded-xl border border-amber-400/40 p-3 text-xs">
          {t("conflictCenter.teamTreeUnavailable", { count: otherScopeTreeItems.length })}
          <button type="button" disabled={busy} onClick={() => { void exportRecoveryScope(currentScope); }}
            className="ml-2 rounded-lg border px-2.5 py-1 disabled:opacity-50">{t("conflictCenter.exportRecovery")}</button>
        </p>
      ) : null}
      {items.length === 0 ? (
        <p className="rounded-2xl border border-app-border/70 bg-app-surface/70 px-4 py-3 text-xs text-muted-foreground backdrop-blur-sm">{queueBlocked && currentScope === "personal" ? t("desktopSyncPanel.checkQueue") : t("conflictCenter.empty")}</p>
      ) : (
        <>
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-app-border/80 bg-app-surface/80 p-3 text-xs shadow-sm backdrop-blur-md">
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={allSelected}
            disabled={busy}
            onChange={toggleAll}
            className="h-3.5 w-3.5 accent-primary"
            aria-label={t("conflictCenter.selectAll")}
          />
          <span className="font-medium">
            {hasExplicitSelection
              ? t("conflictCenter.selection", { action: allSelected ? t("conflictCenter.deselectAll") : t("conflictCenter.all"), count: selectedIds.size })
              : ordinaryResolvableItems.length > 0
                ? t("conflictCenter.oneClickAll", { count: ordinaryResolvableItems.length })
                : t("conflictCenter.allPending", { count: items.length })}
          </span>
        </label>
        {ordinaryResolvableItems.length > 0 || hasExplicitSelection ? (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || bulkTargets.length === 0}
              onClick={() => { void handleAutomaticMerge(); }}
              className="inline-flex items-center gap-1 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-3 py-1.5 font-medium text-white shadow-sm shadow-indigo-500/20 transition-all hover:brightness-105 active:scale-[0.98] disabled:opacity-50"
              title={t("conflictCenter.autoTip")}
            >
              <Merge className="h-3.5 w-3.5" />
              {busy ? t("conflictCenter.processing") : hasExplicitSelection ? t("conflictCenter.autoSelected") : t("conflictCenter.autoAll")}
            </button>
            <button
              type="button"
              disabled={busy || bulkTargets.length === 0}
              onClick={() => { void handleBulkResolve("keep-local"); }}
              className="rounded-xl border border-app-border/90 bg-app-bg/70 px-3 py-1.5 font-medium transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50"
            >
              {busy ? t("conflictCenter.processing") : hasExplicitSelection ? t("conflictCenter.useLocalSelected") : t("conflictCenter.useLocalAll")}
            </button>
            <button
              type="button"
              disabled={busy || bulkTargets.length === 0}
              onClick={() => { void handleBulkResolve("keep-remote"); }}
              className="rounded-xl border border-app-border/90 bg-app-bg/70 px-3 py-1.5 font-medium transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50"
            >
              {busy ? t("conflictCenter.processing") : hasExplicitSelection ? t("conflictCenter.useRemoteSelected") : t("conflictCenter.useRemoteAll")}
            </button>
          </div>
        ) : null}
      </div>

      {warning ? (
        <p role="status" className="flex items-start gap-2 rounded-2xl border border-amber-400/40 bg-amber-500/8 px-3.5 py-2.5 text-xs text-amber-700 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {warning}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="flex items-start gap-2 rounded-2xl border border-destructive/30 bg-destructive/8 px-3.5 py-2.5 text-xs text-destructive">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {error}
        </p>
      ) : null}

      {notice ? (
        <p role="status" className="flex items-start gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/8 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {notice}
        </p>
      ) : null}

      {repairBackup?.scope === getOfflineQueueStorageKey() ? (
        <button type="button" disabled={busy} onClick={() => { void exportRepairBackup(); }}
          className="rounded-xl border border-app-border/90 bg-app-surface/80 px-3 py-1.5 text-xs font-medium transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50">
          {t("treeConflict.exportSavedStructure")}
        </button>
      ) : null}

      {selectedIds.size > 0 ? (
        <div className="space-y-1 text-xs text-muted-foreground">
          <p>{t("treeConflict.selectionCounts", { ordinary: bulkTargets.length, tree: selectedTreeIds.length, attachments: attachmentCount })}</p>
        </div>
      ) : null}

      {[otherItems, treeItems].map((group) => {
        if (group.length === 0) return null;
        const isTreeGroup = group === treeItems;
        const groupKey: "tree" | "other" = isTreeGroup ? "tree" : "other";
        const visibleLimit = visibleCounts[groupKey];
        const visibleGroup = group.slice(0, visibleLimit);
        const hiddenCount = group.length - visibleGroup.length;
        return (
        <section key={groupKey} className="space-y-2.5">
          <h4 className="text-xs font-semibold tracking-tight">
            {isTreeGroup
              ? t("treeConflict.heading", { count: group.length })
              : t("treeConflict.otherHeading", { count: group.length })}
          </h4>
          {isTreeGroup ? (
            <>
              <p className="text-xs text-muted-foreground">{t("treeConflict.structureOnly")}</p>
              <div className="flex flex-wrap gap-2 text-xs">
                <button type="button" disabled={busy || treeActionIds.length === 0}
                  onClick={() => { void handleTreePreview("keep-remote", treeActionIds); }}
                  className="rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-3 py-1.5 font-medium text-white shadow-sm shadow-indigo-500/20 transition-all hover:brightness-105 active:scale-[0.98] disabled:opacity-50">
                  {t("treeConflict.previewRemote")}
                </button>
                <button type="button" disabled={busy || treeActionIds.length === 0}
                  onClick={() => { void handleTreePreview("keep-local", treeActionIds); }}
                  className="rounded-xl border border-app-border/90 bg-app-surface/80 px-3 py-1.5 font-medium transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50">
                  {t("treeConflict.previewLocal")}
                </button>
                <button type="button" disabled={busy}
                  onClick={() => { void handleTreeSync(); }}
                  className="rounded-xl border border-app-border/90 bg-app-surface/80 px-3 py-1.5 font-medium transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50">
                  {t("treeConflict.syncAndCheck")}
                </button>
              </div>
              {treePreviewLoading ? (
                <p role="status" className="flex items-center gap-2 rounded-2xl border border-indigo-500/25 bg-indigo-500/8 px-3.5 py-2.5 text-xs text-indigo-700 dark:text-indigo-300">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  {t("conflictCenter.treePrecheck")}
                </p>
              ) : null}
              {treePreview?.preview.blocked && recovery ? (
                <div className="rounded-xl border border-amber-400/40 p-3 text-xs">
                  <p>{t("conflictCenter.personalRecoveryHint")}</p>
                  <button type="button" disabled={busy} onClick={() => { void exportRecoveryScope("personal"); }}
                    className="mt-2 rounded-lg border px-2.5 py-1 disabled:opacity-50">{t("conflictCenter.exportRecovery")}</button>
                </div>
              ) : null}
              {treePreview ? (
                <TreeRepairReview
                  strategy={treePreview.strategy}
                  preview={treePreview.preview}
                  requestedCount={treePreview.ids.length}
                  names={treeNames}
                  busy={busy}
                  onApply={() => { void handleTreeRepair(); }}
                  onClose={() => setTreePreview(null)}
                />
              ) : null}
            </>
          ) : null}
      <ul className={`space-y-2 ${group.length > 5 ? "max-h-[420px] overflow-y-auto pr-1" : ""}`}>
        {visibleGroup.map((item) => (
          <li key={item.id} className="rounded-2xl border border-app-border/80 bg-app-surface/85 p-3 text-xs shadow-sm backdrop-blur-md transition-all hover:border-indigo-500/30 hover:shadow-md">
            <div className="flex items-start justify-between gap-2.5">
              <div className="flex min-w-0 items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={selectedIds.has(item.id)}
                  disabled={busy}
                  onChange={() => toggleItem(item.id)}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-primary"
                  aria-label={t("conflictCenter.selectConflict", { title: conflictTitle(item) })}
                />
                <div className="min-w-0">
                  <p className="truncate font-semibold">
                    {conflictTitle(item)}
                  </p>
                  <p className="mt-0.5 text-muted-foreground">
                    {isTreeConflict(item.entityType)
                      ? t("conflictCenter.treeDiffHint")
                      : <>{t("conflictCenter.versionSummary", { type: item.entityType === "attachment_organization" ? t("assetOrganization.syncConflictLabel") : t(`conflictCenter.entities.${item.entityType}`, { defaultValue: item.entityType }), local: item.localVersion ?? "?", remote: item.remoteVersion ?? "?" })}{item.diffFields.length > 0 ? t("conflictCenter.fieldDiff", { fields: item.diffFields.slice(0, 4).join("、") }) : ""}</>}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => { void openDetail(item.id); }}
                disabled={busy || detailLoadingId === item.id}
                aria-expanded={selected?.id === item.id}
                className="shrink-0 rounded-xl border border-app-border/90 bg-app-bg/70 px-2.5 py-1 font-medium transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50"
              >
                {detailLoadingId === item.id ? t("conflictCenter.loadingDetail") : selected?.id === item.id ? t("conflictCenter.expanded") : t("conflictCenter.view")}
              </button>
            </div>

            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || (isTreeConflict(item.entityType) && disableTreeSide(item.id, "keep-local"))}
                onClick={() => { void handleResolve(item.id, "keep-local"); }}
                className="rounded-xl border border-app-border/90 bg-app-bg/70 px-2.5 py-1 font-medium transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50"
              >
                {t("conflictCenter.keepLocal")}
              </button>
              <button
                type="button"
                disabled={busy || (isTreeConflict(item.entityType) && disableTreeSide(item.id, "keep-remote"))}
                onClick={() => { void handleResolve(item.id, "keep-remote"); }}
                className="rounded-xl border border-app-border/90 bg-app-bg/70 px-2.5 py-1 font-medium transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50"
              >
                {t("conflictCenter.keepRemote")}
              </button>
              {item.entityType === "note" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => { void handleFork(item.id, "remote"); }}
                  className="rounded-xl border border-app-border/80 bg-app-bg/50 px-2.5 py-1 text-muted-foreground transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50"
                  title={t("conflictCenter.forkTip")}
                >
                  {t("conflictCenter.keepBoth")}
                </button>
              ) : null}
            </div>
            {detailLoadingId === item.id ? (
              <p role="status" className="mt-3 text-muted-foreground">{t("conflictCenter.detailLoading")}</p>
            ) : null}
            {detailError?.id === item.id ? (
              <p role="alert" className="mt-3 rounded-xl border border-amber-400/50 bg-amber-500/8 p-2.5 text-amber-700 dark:text-amber-300">{detailError.message}</p>
            ) : null}
            {selected?.id === item.id && selected.status !== "resolved" ? (
              <div className="mt-3" data-conflict-detail-id={item.id}>
                <ConflictDiff detail={selected} busy={busy} treeNames={treeNames} onClose={() => setSelected(null)}
                  onManual={(payload) => handleManualResolve(selected.id, payload)} />
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {hiddenCount > 0 || visibleLimit > INITIAL_VISIBLE_CONFLICTS ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-app-border/80 bg-app-surface/50 px-3 py-2 text-xs text-muted-foreground">
          <span className="tabular-nums">{t("conflictCenter.visibleCount", { shown: visibleGroup.length, total: group.length })}</span>
          <div className="flex flex-wrap gap-2">
            {hiddenCount > 0 ? (
              <button
                type="button"
                onClick={() => setVisibleCounts((prev) => ({
                  ...prev,
                  [groupKey]: prev[groupKey] + CONFLICT_LOAD_MORE_STEP,
                }))}
                className="rounded-lg border border-app-border/90 bg-app-bg/70 px-2.5 py-1 font-medium text-foreground transition hover:bg-accent"
              >
                {t("conflictCenter.showMore", { count: Math.min(CONFLICT_LOAD_MORE_STEP, hiddenCount) })}
              </button>
            ) : null}
            {visibleLimit > INITIAL_VISIBLE_CONFLICTS ? (
              <button
                type="button"
                onClick={() => setVisibleCounts((prev) => ({
                  ...prev,
                  [groupKey]: INITIAL_VISIBLE_CONFLICTS,
                }))}
                className="rounded-lg border border-app-border/80 px-2.5 py-1 transition hover:bg-accent"
              >
                {t("conflictCenter.collapse")}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
        </section>
      ); })}
        </>
      )}

      {items.length === 0 ? (
        <>
          {warning ? (
            <p role="status" className="flex items-start gap-2 rounded-2xl border border-amber-400/40 bg-amber-500/8 px-3.5 py-2.5 text-xs text-amber-700 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {warning}
            </p>
          ) : null}

          {error ? (
            <p role="alert" className="flex items-start gap-2 rounded-2xl border border-destructive/30 bg-destructive/8 px-3.5 py-2.5 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {error}
            </p>
          ) : null}

          {notice ? (
            <p role="status" className="flex items-start gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/8 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {notice}
            </p>
          ) : null}

          {repairBackup?.scope === getOfflineQueueStorageKey() ? (
            <button type="button" disabled={busy} onClick={() => { void exportRepairBackup(); }}
              className="rounded-xl border border-app-border/90 bg-app-surface/80 px-3 py-1.5 text-xs font-medium transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50">
              {t("treeConflict.exportSavedStructure")}
            </button>
          ) : null}
        </>
      ) : null}

      {historyTotal > 0 || historyEntityType !== "" || historyOpen ? (
        <ResolvedConflictHistory
          items={historyItems}
          total={historyTotal}
          entityType={historyEntityType}
          open={historyOpen}
          busy={busy}
          loadingMore={historyLoadingMore}
          onToggle={() => setHistoryOpen((value) => !value)}
          onEntityTypeChange={setHistoryEntityType}
          onLoadMore={() => { void handleLoadMoreHistory(); }}
          onView={(id) => { void openDetail(id); }}
          titleForItem={conflictTitle}
          onReopen={(item) => { void handleReopen(item); }}
        />
      ) : null}

      {selected?.status === "resolved" ? (
        <ConflictDiff detail={selected} busy={busy} treeNames={treeNames} onClose={() => setSelected(null)}
          onManual={(payload) => handleManualResolve(selected.id,payload)} />
      ) : null}
    </section>
  );
}

function treeParentLabel(value: unknown, names: Map<string, string>, t: TFunction): string {
  return typeof value === "string" && value
    ? names.get(value) || t("treeConflict.unknownParent")
    : t("treeConflict.root");
}

function TreeRepairReview({
  strategy,
  preview,
  requestedCount,
  names,
  busy,
  onApply,
  onClose,
}: {
  strategy: TreeRepairStrategy;
  preview: TreeRepairPreview;
  requestedCount: number;
  names: Map<string, string>;
  busy: boolean;
  onApply: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const region = useRef<HTMLElement>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [showAllChanges, setShowAllChanges] = useState(false);
  useEffect(() => {
    setShowAllChanges(false);
    try {
      region.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      region.current?.focus();
    } catch { /* ignore in jsdom */ }
  }, [preview, strategy, requestedCount]);

  type Snapshot = TreeRepairPreview["changes"][number]["local"];
  const describe = (snapshot: Snapshot): string => {
    if (!snapshot) return t("treeConflict.missingStructure");
    return t("treeConflict.snapshot", {
      parent: treeParentLabel(snapshot.parentId, names, t),
      order: snapshot.sortOrder ?? "—",
      state: t(snapshot.isDeleted ? "treeConflict.deleted" : "treeConflict.active"),
    });
  };

  const exportStructure = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const exportedAt = new Date().toISOString();
      const fileName = `nowen-tree-structure-${exportedAt.replace(/[:.]/g, "-")}.json`;
      const mimeType = "application/json";
      const nodes = preview.changes.flatMap(({ local }) => local ? [{
        id: local.id,
        parentId: local.parentId,
        sortOrder: local.sortOrder,
        isDeleted: local.isDeleted,
        deletedAt: local.deletedAt,
        resourceType: local.resourceType,
        resourceId: local.resourceId,
        nodeType: local.nodeType,
      }] : []);
      const blob = new Blob([JSON.stringify({ version: 1, exportedAt, nodes }, null, 2)], { type: mimeType });
      if (isAndroidNative()) {
        await saveBlobToSystemFile({ blob, fileName, mimeType });
      } else {
        downloadBlob(blob, fileName);
      }
    } catch (err) {
      setExportError(t("treeConflict.exportFailed", { reason: err instanceof Error ? err.message : String(err) }));
    } finally {
      setExporting(false);
    }
  };

  return (
    <section ref={region} tabIndex={-1} aria-label={t("treeConflict.review")}
      className="space-y-2.5 rounded-2xl border border-indigo-500/25 bg-app-surface/85 p-4 text-xs shadow-sm backdrop-blur-md">
      <h5 className="font-semibold">{t(strategy === "keep-local" ? "treeConflict.reviewLocal" : "treeConflict.reviewRemote", {
        count: requestedCount,
      })}</h5>
      {preview.blocked ? (
        <p role="alert" className="rounded-xl border border-amber-400/40 bg-amber-500/8 px-3 py-2 text-amber-700 dark:text-amber-300">
          {t("treeConflict.blocked", { reason: preview.blocked })}
        </p>
      ) : <p className="text-muted-foreground">{t("treeConflict.confirmHint")}</p>}
      {preview.changes.length > 0 ? (
        <div className="max-h-64 overflow-y-auto rounded-xl border border-app-border/70 bg-app-bg/60 p-2">
          <table className="w-full table-fixed border-collapse text-left">
            <thead><tr className="text-muted-foreground">
              <th scope="col" className="pb-1.5">{t("treeConflict.node")}</th>
              <th scope="col" className="pb-1.5">{t("treeConflict.local")}</th>
              <th scope="col" className="pb-1.5">{t("treeConflict.remote")}</th>
            </tr></thead>
            <tbody>
              {(showAllChanges ? preview.changes : preview.changes.slice(0, TREE_PREVIEW_INITIAL_ROWS)).map((change) => (
                <tr key={change.id} className="border-t border-app-border/60 align-top">
                  <th scope="row" className="break-words py-1.5 pr-2 font-medium">{change.title || names.get(change.local?.id ?? change.remote?.id ?? "") || t("treeConflict.untitled")}</th>
                  <td className="break-words py-1.5 pr-2">{describe(change.local)}</td>
                  <td className="break-words py-1.5">{describe(change.remote)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!showAllChanges && preview.changes.length > TREE_PREVIEW_INITIAL_ROWS ? (
            <div className="mt-2 flex items-center justify-between border-t border-app-border/60 pt-2 text-muted-foreground">
              <span>{t("conflictCenter.treePreviewCount", { shown: TREE_PREVIEW_INITIAL_ROWS, total: preview.changes.length })}</span>
              <button
                type="button"
                onClick={() => setShowAllChanges(true)}
                className="rounded-lg border border-app-border/80 px-2 py-0.5 font-medium text-foreground hover:bg-accent"
              >
                {t("conflictCenter.expandAll")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {exportError ? <p role="alert" className="text-destructive">{exportError}</p> : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || exporting || !preview.token || Boolean(preview.blocked)} onClick={onApply}
          className="rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-3 py-1.5 font-medium text-white shadow-sm shadow-indigo-500/20 transition-all hover:brightness-105 active:scale-[0.98] disabled:opacity-50">
          {t("treeConflict.confirm")}
        </button>
        {preview.changes.some(({ local }) => local) ? (
          <button type="button" disabled={busy || exporting} onClick={() => { void exportStructure(); }}
            className="rounded-xl border border-app-border/90 bg-app-bg/70 px-3 py-1.5 font-medium transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50">
            {t("treeConflict.exportStructure")}
          </button>
        ) : null}
        <button type="button" disabled={busy || exporting} onClick={onClose}
          className="rounded-xl border border-app-border/90 bg-app-bg/70 px-3 py-1.5 font-medium transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50">
          {t("treeConflict.closeReview")}
        </button>
      </div>
    </section>
  );
}

function ResolvedConflictHistory({
  items,
  total,
  entityType,
  open,
  busy,
  loadingMore,
  onToggle,
  onEntityTypeChange,
  onLoadMore,
  onView,
  onReopen,
  titleForItem,
}: {
  items: ResolvedConflictSummary[];
  total: number;
  entityType: string;
  open: boolean;
  busy: boolean;
  loadingMore: boolean;
  onToggle: () => void;
  onEntityTypeChange: (entityType: string) => void;
  onLoadMore: () => void;
  onView: (id: string) => void;
  onReopen: (item: ResolvedConflictSummary) => void;
  titleForItem: (item: ResolvedConflictSummary) => string;
}) {
  const {t}=useTranslation();
  const formatResolvedAt = (value: string) => {
    const parsed = new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
    return Number.isNaN(parsed.getTime()) ? value : formatAppDateTime(parsed, undefined, value);
  };

  return (
    <section className="space-y-2.5 rounded-2xl border border-app-border/70 bg-app-surface/65 p-3.5 backdrop-blur-sm">
      <button
        type="button"
        onClick={onToggle}
        className="flex items-center gap-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <History className="h-3.5 w-3.5 text-indigo-500" />
        {t("conflictCenter.resolvedCount", { count: total })}
        <span className="rounded-full bg-app-hover/80 px-2 py-0.5 text-[11px]">{open ? t("conflictCenter.collapse") : t("conflictCenter.expand")}</span>
      </button>
      {open ? (
        <>
          <p className="text-xs text-muted-foreground">
            {t("conflictCenter.reopenHint")}
          </p>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>{t("conflictCenter.type")}</span>
            <select
              aria-label={t("conflictCenter.filterResolved")}
              value={entityType}
              disabled={busy || loadingMore}
              onChange={(event) => onEntityTypeChange(event.target.value)}
              className="rounded-xl border border-app-border/80 bg-background px-2.5 py-1.5 text-foreground outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/20"
            >
              <option value="">{t("conflictCenter.allTypes")}</option>
              {SYNC_CONFLICT_ENTITY_TYPES.map((value) => (
                <option key={value} value={value}>{value==="attachment_organization"?t("assetOrganization.syncConflictLabel"):t(`conflictCenter.entities.${value}`, { defaultValue: value })}</option>
              ))}
            </select>
          </label>
          {items.length === 0 ? (
            <p className="rounded-xl border border-dashed border-app-border/80 p-3 text-xs text-muted-foreground">
              {t("conflictCenter.noResolved")}
            </p>
          ) : null}
          <ul className={`space-y-2 ${items.length > 5 ? "max-h-[420px] overflow-y-auto pr-1" : ""}`}>
            {items.map((item) => (
              <li key={item.id} className="rounded-xl border border-dashed border-app-border/80 bg-app-bg/50 p-3 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium">
                      {titleForItem(item)}
                    </p>
                    <p className="mt-0.5 tabular-nums text-muted-foreground">
                      {t("conflictCenter.resolvedAt", { type: t(`conflictCenter.entities.${item.entityType}`, { defaultValue: item.entityType }), time: formatResolvedAt(item.resolvedAt) })}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onView(item.id)}
                      className="rounded-xl border border-app-border/90 bg-app-surface/80 px-2.5 py-1 font-medium transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50"
                    >
                      {t("conflictCenter.viewRecord")}
                    </button>
                    <button
                      type="button"
                      disabled={busy || isFrozenConflict(item)}
                      onClick={() => onReopen(item)}
                      className="inline-flex items-center gap-1 rounded-xl border border-app-border/90 bg-app-surface/80 px-2.5 py-1 font-medium transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />{t("conflictCenter.reopen")}
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {items.length < total ? (
            <button
              type="button"
              disabled={busy || loadingMore}
              onClick={onLoadMore}
              className="inline-flex items-center gap-1 rounded-xl border border-app-border/90 bg-app-surface/80 px-3 py-1.5 text-xs font-medium transition-all hover:bg-accent active:scale-[0.98] disabled:opacity-50"
            >
              {loadingMore ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {loadingMore ? t("conflictCenter.loadingMore") : t("conflictCenter.loadMore", { shown: items.length, total })}
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/**
 * 差异对照。
 *
 * 只对比字段级差异并展示两侧取值。正文这类大字段做截断预览——
 * 完整逐字符 diff 属于编辑器职责，在设置页里渲染大正文只会拖慢页面。
 */
function AssetConflictFields({detail}:{detail:ConflictDetail}) {
  const {t}=useTranslation();
  const [names,setNames]=useState(new Map<string,string>());
  useEffect(()=>{
    let stale=false;
    const scope=getOfflineQueueStorageKey();
    void import("@/lib/api").then(async({api})=>{
      if(stale || scope!==getOfflineQueueStorageKey()) return;
      const {folders}=await api.attachmentFolders.list();
      if(!stale && scope===getOfflineQueueStorageKey()) setNames(new Map(folders.map(folder=>[folder.id,folder.name])));
    }).catch(()=>{ /* Unavailable folder names are shown explicitly. */ });
    return ()=>{stale=true;};
  },[detail.id]);
  const fields=["name","parentId","folderId","deleted","trashedAt"].filter(field=>
    detail.local && Object.hasOwn(detail.local,field) || detail.remote && Object.hasOwn(detail.remote,field));
  const value=(payload:Record<string,unknown>|null,field:string)=>{
    if(!payload || !Object.hasOwn(payload,field)) return "—";
    const value=payload[field];
    if(field==="parentId" || field==="folderId") return value ? names.get(String(value)) || t("assetOrganization.syncMissingFolder") : t(field==="parentId"?"assetOrganization.syncRoot":"fileExplorer.unarchived");
    if(field==="deleted") return t(value?"assetOrganization.syncDeletedState":"assetOrganization.syncActiveState");
    return value==null?"—":String(value);
  };
  return <table className="mt-2 w-full table-fixed border-collapse"><thead><tr className="text-left text-muted-foreground">
    <th>{t("assetOrganization.syncField")}</th><th>{t("assetOrganization.syncLocal")}</th><th>{t("assetOrganization.syncRemote")}</th>
  </tr></thead><tbody>{fields.map(field=><tr key={field} className="border-t align-top"><td className="py-1">{t(`assetOrganization.syncField_${field}`)}</td>
    <td className="break-words py-1">{value(detail.local,field)}</td><td className="break-words py-1">{value(detail.remote,field)}</td></tr>)}</tbody></table>;
}

function ConflictDiff({
  detail,
  busy,
  onClose,
  onManual,
  treeNames,
}: {
  detail: ConflictDetail;
  busy: boolean;
  onClose: () => void;
  onManual: (payload:Record<string,unknown>) => Promise<void>;
  treeNames: Map<string, string>;
}) {
  const {t}=useTranslation();
  const [editing,setEditing] = useState(false);
  const [draft,setDraft] = useState("");
  const [draftError,setDraftError] = useState<string|null>(null);
  const encrypted = detail.entityType === "note" && [detail.base, detail.local, detail.remote].some(isProtectedNotePayload);
  const preview = (value: unknown): string => {
    if (value === undefined || value === null) return "—";
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return text.length > 200 ? `${text.slice(0, 200)}…` : text;
  };

  const beginManual = () => {
    setDraft(JSON.stringify({...detail.remote,...detail.local},null,2));
    setDraftError(null);
    setEditing(true);
  };

  const submitManual = async () => {
    try {
      const payload = JSON.parse(draft) as unknown;
      if (!payload || Array.isArray(payload) || typeof payload !== "object") {
        throw new Error(t("conflictCenter.jsonObject"));
      }
      setDraftError(null);
      await onManual(payload as Record<string,unknown>);
    } catch (reason) {
      setDraftError(reason instanceof Error ? reason.message : t("conflictCenter.jsonInvalid"));
    }
  };

  return (
    <div className="rounded-2xl border border-app-border/80 bg-app-bg/75 p-3.5 text-xs shadow-inner backdrop-blur-sm">
      <div className="flex items-center justify-between">
        <p className="font-semibold">{t("conflictCenter.diff")}</p>
        <button type="button" onClick={onClose} className="rounded-lg px-2 py-0.5 text-muted-foreground transition-colors hover:bg-app-hover hover:text-foreground">
          {t("conflictCenter.collapse")}
        </button>
      </div>

      {isTreeConflict(detail.entityType) ? (
        <div className="mt-3 space-y-2">
          <p role="status" className="rounded border border-amber-400/40 bg-amber-500/5 p-2 text-amber-700 dark:text-amber-300">
            {t(`conflictCenter.treeAvailability.${treeConflictAvailability(detail)}`)}
          </p>
          <div className="grid grid-cols-2 gap-2">
            <p>{t("conflictCenter.localStructure")}<strong>{detail.local ? t("conflictCenter.exists") : t("conflictCenter.missing")}</strong></p>
            <p>{t("conflictCenter.remoteStructure")}<strong>{detail.remote ? t("conflictCenter.exists") : t("conflictCenter.missing")}</strong></p>
          </div>
          <p className="text-muted-foreground">
            {treeConflictAvailability(detail) === "both" ? t("conflictCenter.checkDiffHint") : t("conflictCenter.precheckHint")}
          </p>
          <table className="w-full table-fixed border-collapse">
            <thead>
              <tr className="text-left text-muted-foreground"><th className="w-1/4 py-1">{t("conflictCenter.structureField")}</th><th className="w-[37.5%] py-1">{t("conflictCenter.local")}</th><th className="w-[37.5%] py-1">{t("conflictCenter.remote")}</th></tr>
            </thead>
            <tbody>
              {TREE_CONFLICT_FIELDS.map(([field]) => (
                <tr key={field} className="border-t align-top">
                  <td className="py-1">{t(`conflictCenter.treeFields.${field}`)}</td>
                  <td className="break-all py-1">{detail.local ? (field === "parentId" ? treeParentLabel(detail.local.parentId, treeNames, t) : preview(detail.local[field])) : t("conflictCenter.unsynced")}</td>
                  <td className="break-all py-1">{detail.remote ? (field === "parentId" ? treeParentLabel(detail.remote.parentId, treeNames, t) : preview(detail.remote[field])) : t("conflictCenter.unsynced")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : detail.entityType==="attachment_organization" ? (
        <AssetConflictFields key={detail.id} detail={detail}/>
      ) : encrypted ? (
        <div className="mt-2 grid grid-cols-2 gap-3">
          <div><p className="font-medium">{t("conflictCenter.localVersion")}</p><p className="mt-1">{String(detail.local?.title || t("conflictCenter.encryptedNote"))}</p><p className="text-muted-foreground">{t("conflictCenter.encryptedContent")}</p></div>
          <div><p className="font-medium">{t("conflictCenter.remoteVersion")}</p><p className="mt-1">{String(detail.remote?.title || t("conflictCenter.encryptedNote"))}</p><p className="text-muted-foreground">{t("conflictCenter.encryptedContent")}</p></div>
        </div>
      ) : detail.diffFields.length === 0 ? (
        <p className="mt-2 text-muted-foreground">{t("conflictCenter.sameContent")}</p>
      ) : (
        <table className="mt-2 w-full table-fixed border-collapse">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="w-1/5 py-1">{t("conflictCenter.field")}</th>
              <th className="w-2/5 py-1">{t("conflictCenter.local")}</th>
              <th className="w-2/5 py-1">{t("conflictCenter.remote")}</th>
            </tr>
          </thead>
          <tbody>
            {detail.diffFields.map((field) => (
              <tr key={field} className="border-t align-top">
                <td className="py-1 font-mono">{field}</td>
                <td className="py-1 break-words">{preview(detail.local?.[field])}</td>
                <td className="py-1 break-words">{preview(detail.remote?.[field])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {detail.status === "resolved" ? (
        <p className="mt-3 border-t pt-3 text-muted-foreground">
          {t("conflictCenter.resolvedHint")}
        </p>
      ) : isTreeConflict(detail.entityType) ? (
        <p className="mt-3 border-t pt-3 text-muted-foreground">
          {isTreeLifecycleConflict(detail)
            ? t(canResolveTreeLifecycle(detail, "keep-remote") || canResolveTreeLifecycle(detail, "keep-local")
              ? "treeConflict.nativeLifecycleHint" : "treeConflict.lifecycleHint")
            : t("treeConflict.previewHint")}
        </p>
      ) : detail.entityType==="attachment_organization" ? (
        <p className="mt-3 border-t pt-3 text-muted-foreground">{t("assetOrganization.syncConflictHint")}</p>
      ) : encrypted ? (
        <p className="mt-3 border-t pt-3 text-muted-foreground">
          {t("conflictCenter.encryptedHint")}
        </p>
      ) : (
        <details className="mt-3 border-t border-app-border/70 pt-3">
          <summary className="cursor-pointer select-none text-xs text-muted-foreground hover:text-foreground">
            {t("conflictCenter.advancedManual")}
          </summary>
          {editing ? (
            <div className="mt-2.5 space-y-2.5">
              <p className="font-semibold">{t("conflictCenter.editMerged")}</p>
              <p className="text-muted-foreground">{t("conflictCenter.draftHint")}</p>
              <textarea value={draft} onChange={(event) => setDraft(event.target.value)} spellCheck={false}
                className="min-h-56 w-full resize-y rounded-xl border border-app-border/80 bg-background p-2.5 font-mono text-xs outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/20" />
              {draftError ? <p className="text-destructive">{draftError}</p> : null}
              <div className="flex gap-2">
                <button type="button" disabled={busy} onClick={() => { void submitManual(); }}
                  className="rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-3 py-1.5 font-medium text-white shadow-sm shadow-indigo-500/20 transition-all hover:brightness-105 active:scale-[0.98] disabled:opacity-50">
                  {busy ? t("conflictCenter.saving") : t("conflictCenter.saveMerged")}
                </button>
                <button type="button" disabled={busy} onClick={() => setEditing(false)} className="rounded-xl border border-app-border/90 px-3 py-1.5 font-medium transition-colors hover:bg-accent">{t("conflictCenter.cancel")}</button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={beginManual}
              className="mt-2.5 inline-flex items-center gap-1 rounded-xl border border-app-border/90 bg-app-surface/80 px-3 py-1.5 font-medium transition-all hover:bg-accent active:scale-[0.98]">
              <Merge className="h-3.5 w-3.5" />{t("conflictCenter.manualMerge")}
            </button>
          )}
        </details>
      )}
    </div>
  );
}
