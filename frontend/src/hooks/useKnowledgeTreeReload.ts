import i18next from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { getKnowledgeTreeExpansionScope } from "@/lib/knowledgeTreeExpansion";
import { loadKnowledgeTreeOnEntry } from "@/lib/knowledgeTreeInitialLoad";

export const KNOWLEDGE_TREE_CHANGED_EVENT = "nowen:knowledge-tree-changed";
const KNOWLEDGE_TREE_LOADING_EVENT = "nowen:knowledge-tree-loading";

export function useActiveSidebarSurface(variant: "desktop" | "mobile") {
  const mediaQuery = variant === "desktop" ? "(min-width: 768px)" : "(max-width: 767px)";
  const [active, setActive] = useState(() =>
    typeof window === "undefined" ? variant === "desktop" : window.matchMedia(mediaQuery).matches,
  );

  useEffect(() => {
    const media = window.matchMedia(mediaQuery);
    const update = () => setActive(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [mediaQuery]);

  return active;
}

const NO_NODES: KnowledgeTreeNode[] = [];

async function readTree() {
  const [owned, shared] = await Promise.allSettled([knowledgeTreeApi.list(), knowledgeTreeApi.listShared()]);
  if (owned.status === "rejected") throw owned.reason;
  return { owned: owned.value, shared };
}

// The sidebar and note list can receive the same invalidation. Only share reads
// scheduled together, never a response from before a later write or scope switch.
let scheduled: { scope: string; promise: Promise<Awaited<ReturnType<typeof readTree>> | null> } | null = null;

function scheduleTreeRead(scope: string) {
  if (scheduled?.scope === scope) return scheduled.promise;
  const promise = Promise.resolve().then(() => {
    if (scheduled?.promise === promise) scheduled = null;
    if (scope !== getKnowledgeTreeExpansionScope()) return null;
    return readTree();
  });
  scheduled = { scope, promise };
  return promise;
}

export function useKnowledgeTreeReload(
  variant: "desktop" | "mobile" | "list",
  active: boolean,
  onLoaded?: (nodes: KnowledgeTreeNode[], scope: string, sharedComplete: boolean) => void,
  refreshToken?: number,
) {
  const [nodes, setNodes] = useState<KnowledgeTreeNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sharedLoadError, setSharedLoadError] = useState<string | null>(null);
  const generation = useRef(0);
  const mounted = useRef(false);
  const scopeRef = useRef<string | null>(null);
  const queued = useRef<Promise<void> | null>(null);
  const lastMerged = useRef<{ owned: KnowledgeTreeNode[]; shared: KnowledgeTreeNode[]; nodes: KnowledgeTreeNode[] } | null>(null);

  const reload = useCallback((onEntry = false): Promise<void> => {
    if (!active || !mounted.current) return Promise.resolve();
    const scope = getKnowledgeTreeExpansionScope();
    if (scopeRef.current !== scope) {
      scopeRef.current = scope;
      setNodes([]);
      setSharedLoadError(null);
    } else if (queued.current) {
      return queued.current;
    }

    const request = ++generation.current;
    const current = () => request === generation.current && scope === getKnowledgeTreeExpansionScope();
    const load = async () => {
      // Initial retries can outlive the panel, workspace or a newer refresh.
      if (!current()) return null;
      return scheduleTreeRead(scope);
    };

    // A mutation broadcasts a change and may also await reload() to reveal a new row.
    // Share only the queued read. A change after the read starts needs a fresh snapshot.
    const pending = Promise.resolve().then(async () => {
      if (request !== generation.current) return;
      queued.current = null;
      try {
        const result = onEntry ? await loadKnowledgeTreeOnEntry(load) : await load();
        if (!result || !current()) return;
        const { owned, shared } = result;
        const sharedNodes = shared.status === "fulfilled" ? shared.value.nodes : NO_NODES;
        setSharedLoadError(shared.status === "rejected"
          ? shared.reason?.message || i18next.t("knowledgeTreeUi.loadSharedFailed")
          : null);
        // 两份都和上次相同时沿用上次的合并结果，目录树不用重新计算。
        const last = lastMerged.current;
        const merged = last?.owned === owned.nodes && last.shared === sharedNodes
          ? last.nodes
          : Array.from(new Map([...owned.nodes, ...sharedNodes].map((node) => [node.id, node])).values());
        lastMerged.current = { owned: owned.nodes, shared: sharedNodes, nodes: merged };
        setNodes(merged);
        onLoaded?.(merged, scope, shared.status === "fulfilled");
      } catch (cause) {
        if (current()) {
          if (variant === "list") setNodes([]);
          setError((cause as { message?: string } | null)?.message || i18next.t("knowledgeTreeUi.loadFailed"));
        }
      } finally {
        if (request === generation.current) {
          setLoading(false);
          if (variant !== "list") window.dispatchEvent(new CustomEvent(KNOWLEDGE_TREE_LOADING_EVENT, { detail: { loading: false, variant } }));
        }
      }
    });
    queued.current = pending;
    setLoading(true);
    setError(null);
    if (variant !== "list") window.dispatchEvent(new CustomEvent(KNOWLEDGE_TREE_LOADING_EVENT, { detail: { loading: true, variant } }));
    return pending;
  }, [active, onLoaded, variant]);

  useEffect(() => {
    if (!active) {
      if (variant === "list") setNodes([]);
      return;
    }
    mounted.current = true;
    const refresh = () => void reload();
    window.addEventListener("nowen:workspace-changed", refresh);
    window.addEventListener(KNOWLEDGE_TREE_CHANGED_EVENT, refresh);
    void reload(variant !== "list");
    return () => {
      mounted.current = false;
      generation.current++;
      queued.current = null;
      window.removeEventListener("nowen:workspace-changed", refresh);
      window.removeEventListener(KNOWLEDGE_TREE_CHANGED_EVENT, refresh);
    };
  }, [active, reload, refreshToken, variant]);

  return { nodes, setNodes, loading, error, sharedLoadError, reload };
}
