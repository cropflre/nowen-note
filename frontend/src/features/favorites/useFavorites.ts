import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, getCurrentWorkspace } from "@/lib/api";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import {
  KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT,
  loadUnlockedFolderIds,
} from "@/lib/knowledgeTreePassword";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { realtime } from "@/lib/realtime";
import { readableError } from "@/lib/toast";
import { emitKnowledgeTreeRefresh } from "@/lib/workspaceRefreshBridge";
import { useApp, useAppActions } from "@/store/AppContext";
import type { MindMapListItem, NoteListItem } from "@/types";
import { buildFavoriteItems } from "./favoritesModel";
import type { FavoriteItem, FavoriteMutationFailure, FavoriteUnfavoriteResult } from "./favoritesTypes";

const UNFAVORITE_CONCURRENCY = 6;

export function useFavorites(workspaceId: string, refreshToken: number) {
  const { t } = useTranslation();
  const { state } = useApp();
  const actions = useAppActions();

  const [notes, setNotes] = useState<NoteListItem[]>([]);
  const [mindMaps, setMindMaps] = useState<MindMapListItem[]>([]);
  const [treeNodes, setTreeNodes] = useState<KnowledgeTreeNode[]>([]);
  const [unlockedFolderIds, setUnlockedFolderIds] = useState<Set<string>>(() => loadUnlockedFolderIds());
  const [mindMapsEnabled, setMindMapsEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [featuresVersion, setFeaturesVersion] = useState(0);

  const requestSeqRef = useRef(0);
  const loadedRef = useRef(false);
  const activeNoteRef = useRef(state.activeNote);
  activeNoteRef.current = state.activeNote;
  const tRef = useRef(t);
  tRef.current = t;

  useEffect(() => {
    const onPasswordSessionChanged = () => {
      setUnlockedFolderIds(loadUnlockedFolderIds());
    };
    const onFeaturesChanged = () => {
      setFeaturesVersion((version) => version + 1);
    };
    window.addEventListener(KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT, onPasswordSessionChanged);
    window.addEventListener("nowen:workspace-features-changed", onFeaturesChanged);
    return () => {
      window.removeEventListener(KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT, onPasswordSessionChanged);
      window.removeEventListener("nowen:workspace-features-changed", onFeaturesChanged);
    };
  }, []);

  const reload = useCallback(async (options?: { silent?: boolean }) => {
    const seq = ++requestSeqRef.current;
    const scope = getOfflineQueueStorageKey();
    const localMode = isMobileLocalMode();
    const isStale = () => (
      seq !== requestSeqRef.current
      || getCurrentWorkspace() !== workspaceId
      || getOfflineQueueStorageKey() !== scope
    );

    if (!options?.silent) setLoading(true);
    setError(null);

    try {
      let allowMindMaps = true;
      if (!localMode && workspaceId && workspaceId !== "personal") {
        try {
          const features = await api.getWorkspaceFeatures(workspaceId);
          if (features && features.mindmaps === false) {
            allowMindMaps = false;
          }
        } catch {
          // 特性开关读取失败时按可用兜底，具体脑图接口若拒绝再降级忽略。
        }
      }

      if (isStale()) return;
      setMindMapsEnabled(allowMindMaps);

      const notesPromise = api.getNotes({ isFavorite: "1" });
      const mindMapsPromise = allowMindMaps
        ? api.getMindMaps(workspaceId).catch(() => [] as MindMapListItem[])
        : Promise.resolve([] as MindMapListItem[]);
      const treePromise = Promise.allSettled([
        knowledgeTreeApi.list(),
        localMode ? Promise.resolve({ nodes: [] as KnowledgeTreeNode[] }) : knowledgeTreeApi.listShared(),
      ]);

      const [nextNotes, nextMindMaps, treeResults] = await Promise.all([
        notesPromise,
        mindMapsPromise,
        treePromise,
      ]);

      if (isStale()) return;

      const ownedNodes = treeResults[0].status === "fulfilled" ? treeResults[0].value.nodes : [];
      const sharedNodes = treeResults[1].status === "fulfilled" ? treeResults[1].value.nodes : [];
      const mergedNodes = Array.from(
        new Map([...ownedNodes, ...sharedNodes].map((node) => [node.id, node])).values(),
      );

      loadedRef.current = true;
      setNotes(Array.isArray(nextNotes) ? nextNotes : []);
      setMindMaps(Array.isArray(nextMindMaps) ? nextMindMaps : []);
      setTreeNodes(mergedNodes);
      setUnlockedFolderIds(loadUnlockedFolderIds());
    } catch (cause) {
      // 后台刷新没成功时，已经列出的收藏照样能看能点。
      if (isStale() || (options?.silent && loadedRef.current)) return;
      setError(cause instanceof Error ? readableError(cause.message) : tRef.current("favoritesCenter.loadFailed"));
    } finally {
      if (!isStale()) setLoading(false);
    }
  }, [workspaceId]);

  const hasLoadedOnceRef = useRef(false);

  useEffect(() => {
    const silent = hasLoadedOnceRef.current;
    hasLoadedOnceRef.current = true;
    void reload({ silent });
  }, [reload, refreshToken, featuresVersion]);

  useEffect(() => {
    const silentReload = () => {
      void reload({ silent: true });
    };
    window.addEventListener("nowen:workspace-refresh-applied", silentReload);
    const offs = ["note:deleted", "notes:deleted", "note:updated"].map((event) => realtime.on(event, silentReload));
    return () => {
      window.removeEventListener("nowen:workspace-refresh-applied", silentReload);
      offs.forEach((off) => off());
    };
  }, [reload]);

  const items = useMemo(
    () => buildFavoriteItems({
      notes,
      mindMaps: mindMapsEnabled ? mindMaps : [],
      treeNodes,
      notebooks: state.notebooks,
      unlockedFolderIds,
      labels: {
        space: t("favoritesCenter.currentSpace"),
        shared: t("favoritesCenter.sharedWithMe"),
        untitledNote: t("common.untitledNote"),
        untitledMindMap: t("mindMap.untitled"),
        mindmapPreview: t("noteList.mindmapPreview"),
        diagramPreview: t("noteList.diagramPreview"),
      },
    }),
    [mindMaps, mindMapsEnabled, notes, state.notebooks, t, treeNodes, unlockedFolderIds],
  );

  const unfavorite = useCallback(async (targets: FavoriteItem[]): Promise<FavoriteUnfavoriteResult> => {
    if (targets.length === 0) return { succeededKeys: [], failures: [] };
    const scope = getOfflineQueueStorageKey();
    setBusy(true);

    const succeededKeys: string[] = [];
    const succeededNoteIds = new Set<string>();
    const succeededMindMapIds = new Set<string>();
    const failures: FavoriteMutationFailure[] = [];

    try {
      for (let i = 0; i < targets.length; i += UNFAVORITE_CONCURRENCY) {
        const batch = targets.slice(i, i + UNFAVORITE_CONCURRENCY);
        const settled = await Promise.allSettled(
          batch.map(async (target) => {
            if (target.source === "mindmap") {
              await api.toggleStarMindMap(target.id);
              return target;
            }
            await api.updateNote(target.id, { isFavorite: 0 });
            return target;
          }),
        );

        settled.forEach((result, index) => {
          const target = batch[index];
          if (result.status === "fulfilled") {
            succeededKeys.push(target.key);
            if (target.source === "mindmap") succeededMindMapIds.add(target.id);
            else succeededNoteIds.add(target.id);
          } else {
            failures.push({
              key: target.key,
              title: target.title,
              error: result.reason instanceof Error
                ? result.reason.message
                : tRef.current("favoritesCenter.operationFailed"),
            });
          }
        });
      }

      if (getCurrentWorkspace() !== workspaceId || getOfflineQueueStorageKey() !== scope) {
        return { succeededKeys, failures };
      }

      if (succeededNoteIds.size > 0) {
        setNotes((prev) => prev.filter((note) => !succeededNoteIds.has(note.id)));
        const currentActive = activeNoteRef.current;
        if (currentActive && succeededNoteIds.has(currentActive.id)) {
          actions.setActiveNote({ ...currentActive, isFavorite: 0 });
        }
        succeededNoteIds.forEach((id) => {
          actions.updateNoteInList({ id, isFavorite: 0 });
        });
      }

      if (succeededMindMapIds.size > 0) {
        setMindMaps((prev) => prev.filter((map) => !succeededMindMapIds.has(map.id)));
      }

      if (succeededKeys.length > 0) {
        actions.refreshNotes();
        emitKnowledgeTreeRefresh("favorites-changed");
      }

      return { succeededKeys, failures };
    } finally {
      setBusy(false);
    }
  }, [actions, workspaceId]);

  return {
    items,
    mindMapsEnabled,
    loading,
    busy,
    error,
    reload,
    unfavorite,
  };
}
