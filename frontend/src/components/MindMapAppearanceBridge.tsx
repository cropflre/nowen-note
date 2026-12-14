import React, { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlignLeft, LayoutTemplate, Loader2 } from "lucide-react";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import type { MindMap } from "@/types";
import {
  getMindMapNodeStyle,
  MINDMAP_APPEARANCE_EVENT,
  parseMindMapDocument,
  preserveMindMapNodeStyleInSerializedData,
  withMindMapNodeStyle,
  type MindMapDocument,
  type MindMapNodeStyle,
} from "@/lib/mindMapAppearance";
import "./MindMapAppearanceBridge.css";

const API_PATCH_FLAG = Symbol.for("nowen.mindMapAppearance.apiPatch");
const MAX_RECENT_MAPS = 12;
/** 768–1359 像素宽的窗口放不下文字，只留图标；手机上是浮动胶囊，保留文字。 */
const LABEL_CLASS = "whitespace-nowrap md:hidden min-[1360px]:inline";

type MindMapSnapshot = {
  map: MindMap;
  document: MindMapDocument;
  nodeStyle: MindMapNodeStyle;
};

type MindMapAppearanceState = {
  active: MindMapSnapshot | null;
  candidates: MindMapSnapshot[];
};

const runtimeState: MindMapAppearanceState = {
  active: null,
  candidates: [],
};

function dispatchAppearanceState(): void {
  window.dispatchEvent(new CustomEvent(MINDMAP_APPEARANCE_EVENT, {
    detail: {
      activeId: runtimeState.active?.map.id || null,
      nodeStyle: runtimeState.active?.nodeStyle || "card",
    },
  }));
}

function setDocumentNodeStyle(nodeStyle: MindMapNodeStyle): void {
  document.documentElement.dataset.nowenMindmapNodeStyle = nodeStyle;
}

function toSnapshot(map: MindMap): MindMapSnapshot | null {
  const document = parseMindMapDocument(map.data);
  if (!document) return null;
  return {
    map,
    document,
    nodeStyle: getMindMapNodeStyle(document),
  };
}

function rememberCandidate(map: MindMap): void {
  const snapshot = toSnapshot(map);
  if (!snapshot) return;
  runtimeState.candidates = [
    snapshot,
    ...runtimeState.candidates.filter((candidate) => candidate.map.id !== snapshot.map.id),
  ].slice(0, MAX_RECENT_MAPS);
}

function activateSnapshot(snapshot: MindMapSnapshot): void {
  runtimeState.active = snapshot;
  setDocumentNodeStyle(snapshot.nodeStyle);
  dispatchAppearanceState();
}

function syncActiveMap(map: MindMap): void {
  const snapshot = toSnapshot(map);
  if (!snapshot) return;
  rememberCandidate(map);
  if (runtimeState.active?.map.id === map.id) activateSnapshot(snapshot);
}

function resolveDisplayedSnapshot(): MindMapSnapshot | null {
  // 用同一个模板新建的图，标题和中心主题都一样，只能按编辑器标出的 id 认。
  const mapId = document.querySelector('[data-mindmap-node-id="root"]')
    ?.closest<HTMLElement>("[data-mindmap-id]")?.dataset.mindmapId;
  if (!mapId) return null;
  return runtimeState.candidates.find((candidate) => candidate.map.id === mapId)
    || (runtimeState.active?.map.id === mapId ? runtimeState.active : null);
}

function findMindMapToolbarHost(): HTMLElement | null {
  const rootNode = document.querySelector<HTMLElement>('[data-mindmap-node-id="root"]');
  const content = rootNode?.closest<HTMLElement>(".flex-1.flex.overflow-hidden");
  const shell = content?.parentElement;
  if (!rootNode || !content || !shell) return null;
  const header = Array.from(shell.children).find((child) =>
    child instanceof HTMLElement && child.classList.contains("border-b"));
  const host = header?.lastElementChild;
  return host instanceof HTMLElement ? host : null;
}

function markMindMapMiniMaps(): void {
  const rootNode = document.querySelector<HTMLElement>('[data-mindmap-node-id="root"]');
  const content = rootNode?.closest<HTMLElement>(".flex-1.flex.overflow-hidden");
  if (!content) return;
  content.querySelectorAll<SVGSVGElement>("svg.cursor-pointer").forEach((svg) => {
    if (svg.querySelector("rect")) svg.dataset.nowenMindmapMinimap = "true";
  });
}

function installMindMapApiPatch(): void {
  if (typeof window === "undefined") return;
  const taggedApi = api as typeof api & Record<PropertyKey, unknown>;
  if (taggedApi[API_PATCH_FLAG]) return;
  taggedApi[API_PATCH_FLAG] = true;

  const nativeGetMindMap = api.getMindMap.bind(api);
  const nativeUpdateMindMap = api.updateMindMap.bind(api);

  api.getMindMap = (async (...args: Parameters<typeof nativeGetMindMap>) => {
    const map = await nativeGetMindMap(...args);
    rememberCandidate(map);
    window.requestAnimationFrame(() => {
      const displayed = resolveDisplayedSnapshot();
      if (displayed) activateSnapshot(displayed);
    });
    return map;
  }) as typeof api.getMindMap;

  api.updateMindMap = (async (...args: Parameters<typeof nativeUpdateMindMap>) => {
    const [mapId, payload] = args;
    let nextArgs = args;
    const active = runtimeState.active;
    if (
      active?.map.id === mapId
      && payload
      && typeof payload === "object"
      && typeof (payload as { data?: unknown }).data === "string"
    ) {
      const nextPayload = {
        ...payload,
        data: preserveMindMapNodeStyleInSerializedData(
          (payload as { data: string }).data,
          active.nodeStyle,
        ),
      };
      nextArgs = [mapId, nextPayload] as Parameters<typeof nativeUpdateMindMap>;
    }

    const updated = await nativeUpdateMindMap(...nextArgs);
    syncActiveMap(updated);
    return updated;
  }) as typeof api.updateMindMap;
}

installMindMapApiPatch();

function useAppearanceCopy() {
  const language = (localStorage.getItem("i18nextLng") || navigator.language || "").toLowerCase();
  return language.startsWith("zh")
    ? {
      label: "节点样式",
      card: "卡片",
      minimal: "简洁",
      saveFailed: "思维导图样式保存失败",
    }
    : {
      label: "Node style",
      card: "Card",
      minimal: "Minimal",
      saveFailed: "Failed to save mind map style",
    };
}

export default function MindMapAppearanceBridge() {
  const copy = useAppearanceCopy();
  const [active, setActive] = useState<MindMapSnapshot | null>(runtimeState.active);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [saving, setSaving] = useState(false);

  const refreshDomState = useCallback(() => {
    const displayed = resolveDisplayedSnapshot();
    if (displayed && displayed.map.id !== runtimeState.active?.map.id) activateSnapshot(displayed);
    const nextHost = findMindMapToolbarHost();
    markMindMapMiniMaps();
    setHost((current) => current === nextHost ? current : nextHost);
    setVisible(Boolean(nextHost && displayed));
    setActive(runtimeState.active);
  }, []);

  useEffect(() => {
    const onState = () => refreshDomState();
    window.addEventListener(MINDMAP_APPEARANCE_EVENT, onState);
    window.addEventListener("nowen:workspace-changed", onState);

    let frame = 0;
    const observer = new MutationObserver(() => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(refreshDomState);
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-mindmap-id"] });
    refreshDomState();

    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
      window.removeEventListener(MINDMAP_APPEARANCE_EVENT, onState);
      window.removeEventListener("nowen:workspace-changed", onState);
    };
  }, [refreshDomState]);

  const changeStyle = async (nodeStyle: MindMapNodeStyle) => {
    const current = runtimeState.active;
    if (!current || current.nodeStyle === nodeStyle || saving) return;

    const previous = current;
    const optimistic: MindMapSnapshot = {
      ...current,
      document: withMindMapNodeStyle(current.document, nodeStyle),
      nodeStyle,
    };
    activateSnapshot(optimistic);
    setActive(optimistic);
    setSaving(true);
    try {
      const updated = await api.updateMindMap(current.map.id, {
        data: JSON.stringify(optimistic.document),
      });
      const next = toSnapshot(updated);
      if (next) activateSnapshot(next);
    } catch (error) {
      activateSnapshot(previous);
      toast.error((error as Error)?.message || copy.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  if (!visible || !host || !active) return null;

  return createPortal(
    <div
      data-mindmap-appearance-control="true"
      className="ml-1 hidden items-center gap-0.5 rounded-lg border border-app-border/70 bg-app-surface/80 p-0.5 shadow-sm backdrop-blur sm:flex"
      title={copy.label}
    >
      <button
        type="button"
        aria-pressed={active.nodeStyle === "card"}
        disabled={saving}
        onClick={() => void changeStyle("card")}
        aria-label={copy.card}
        title={copy.card}
        className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition md:px-1.5 min-[1360px]:px-2 ${
          active.nodeStyle === "card"
            ? "bg-accent-primary text-white shadow-sm"
            : "text-tx-secondary hover:bg-app-hover"
        }`}
      >
        <LayoutTemplate size={12} />
        <span className={LABEL_CLASS}>{copy.card}</span>
      </button>
      <button
        type="button"
        aria-pressed={active.nodeStyle === "minimal"}
        disabled={saving}
        onClick={() => void changeStyle("minimal")}
        aria-label={copy.minimal}
        title={copy.minimal}
        className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition md:px-1.5 min-[1360px]:px-2 ${
          active.nodeStyle === "minimal"
            ? "bg-accent-primary text-white shadow-sm"
            : "text-tx-secondary hover:bg-app-hover"
        }`}
      >
        {saving ? <Loader2 size={12} className="animate-spin" /> : <AlignLeft size={12} />}
        <span className={LABEL_CLASS}>{copy.minimal}</span>
      </button>
    </div>,
    host,
  );
}
