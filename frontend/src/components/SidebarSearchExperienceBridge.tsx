import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import KnowledgeTreePanel from "@/components/KnowledgeTreeCreateMenuRuntime";
import KnowledgeTreeSortButton from "@/components/KnowledgeTreeSortButton";
import NoteAppearanceBridge from "@/components/NoteAppearanceBridge";
import TaskQuickCaptureBridge from "@/components/tasks/TaskQuickCaptureBridge";
import {
  applySidebarSearchExperience,
  KNOWLEDGE_TREE_FILTER_SELECTOR,
  SIDEBAR_SEARCH_SURFACE_SELECTOR,
} from "@/lib/sidebarSearchExperience";
import {
  loadMobileKnowledgeTreeCompact,
  loadMobileKnowledgeTreeViewMode,
  MOBILE_KNOWLEDGE_TREE_COMPACT_CHANGED_EVENT,
  MOBILE_KNOWLEDGE_TREE_COMPACT_STORAGE_KEY,
  MOBILE_KNOWLEDGE_TREE_VIEW_MODE_CHANGED_EVENT,
  type MobileKnowledgeTreeViewMode,
} from "@/lib/mobileKnowledgeTreeViewMode";

import {
  getPortalHostKey,
  removeOwnedPortalHostSafely,
} from "@/lib/safePortalHost";

const SORT_SLOT_ATTRIBUTE = "data-knowledge-tree-sort-slot";
const SORT_SLOT_OWNED_ATTRIBUTE = "data-knowledge-tree-sort-slot-owned";
const MOBILE_TREE_SLOT_ATTRIBUTE = "data-mobile-knowledge-tree-classic-slot";
const MOBILE_NAVIGATOR_SELECTOR = '[data-sidebar-variant="mobile"] [data-nowen-mobile-knowledge-tree="flat-navigation"]';
let sortSlotSequence = 0;
let mobileModeSurfaceSequence = 0;

/**
 * Android already shortens the WebView with adjustResize when the IME opens. The normal
 * Markdown editor also adds --keyboard-height as padding to its outer scroll container, which
 * double-counts that space and creates a second scrollbar around CodeMirror. While the body has
 * focus we let CodeMirror own scrolling and reclaim the duplicate in-editor title row.
 */
export const MOBILE_MARKDOWN_KEYBOARD_LAYOUT_CSS = `
@media (max-width: 767px) {
  html[data-keyboard="open"]
    [data-markdown-mobile-editing-compact="true"][data-markdown-body-focused]
    [data-markdown-scroll-container="true"] {
    min-height: 0 !important;
    padding-bottom: 0 !important;
    overflow: hidden !important;
    overscroll-behavior: contain;
  }

  html[data-keyboard="open"]
    [data-markdown-mobile-editing-compact="true"][data-markdown-body-focused]
    [data-markdown-mobile-title] {
    display: none !important;
  }

  html[data-keyboard="open"]
    [data-markdown-mobile-editing-compact="true"][data-markdown-body-focused]
    [data-markdown-mobile-title] + div {
    min-height: 0 !important;
    padding-bottom: 0 !important;
    overflow: hidden !important;
    overscroll-behavior: contain;
  }

  html[data-keyboard="open"]
    [data-markdown-mobile-editing-compact="true"][data-markdown-body-focused]
    [data-markdown-mobile-title] + div > div {
    min-height: 0 !important;
    height: 100% !important;
    overflow: hidden !important;
  }

  html[data-keyboard="open"]
    [data-markdown-mobile-editing-compact="true"][data-markdown-body-focused]
    .nowen-md-editor,
  html[data-keyboard="open"]
    [data-markdown-mobile-editing-compact="true"][data-markdown-body-focused]
    .nowen-md-editor > .cm-editor {
    min-height: 0 !important;
    height: 100% !important;
    max-height: 100% !important;
  }

  html[data-keyboard="open"]
    [data-markdown-mobile-editing-compact="true"][data-markdown-body-focused]
    .nowen-md-editor .cm-scroller {
    overflow: auto !important;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }
}
`;

export function getFocusedMobileMarkdownRoot(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const content = target.closest(".cm-content");
  if (!content || !content.closest(".nowen-md-editor")) return null;
  return content.closest<HTMLElement>('[data-markdown-mobile-editing-compact]');
}

interface MobileModeSurface {
  id: string;
  navigatorSurface: HTMLElement;
  treeSlot: HTMLElement;
}

function directChildWithAttribute(parent: HTMLElement, attribute: string): HTMLElement | null {
  return Array.from(parent.children).find(
    (child): child is HTMLElement => child instanceof HTMLElement && child.hasAttribute(attribute),
  ) || null;
}

function collectSortSlots(): HTMLElement[] {
  const slots: HTMLElement[] = [];
  const inputs = Array.from(document.querySelectorAll<HTMLInputElement>(KNOWLEDGE_TREE_FILTER_SELECTOR));

  for (const input of inputs) {
    if (input.closest("[data-mobile-sidebar-search-slot]")) continue;
    const filterSurface = input.parentElement;
    const toolbar = filterSurface?.parentElement;
    if (!(filterSurface instanceof HTMLElement) || !(toolbar instanceof HTMLElement)) continue;

    const mobile = Boolean(input.closest<HTMLElement>('[data-knowledge-tree-variant="mobile"]'));
    const treePanel = input.closest<HTMLElement>('[data-nowen-knowledge-tree="embedded"]');
    const compactToolbar = treePanel?.dataset.knowledgeTreeCompactToolbar === "true";
    if (compactToolbar) {
      // 仅对 Bridge 自建的槽位做延迟回收，绝不同步移除 React 托管或 Portal 仍在使用的 DOM 节点。
      const ownedSlot = toolbar.querySelector<HTMLElement>(
        `[${SORT_SLOT_ATTRIBUTE}][${SORT_SLOT_OWNED_ATTRIBUTE}="true"]`,
      );
      if (ownedSlot) {
        ownedSlot.style.display = "none";
        removeOwnedPortalHostSafely(ownedSlot);
      }
      continue;
    }
    let slot = treePanel?.querySelector<HTMLElement>(
      `[${SORT_SLOT_ATTRIBUTE}="mobile-toolbar"]`,
    ) || toolbar.querySelector<HTMLElement>(`[${SORT_SLOT_ATTRIBUTE}]`);
    if (!slot && mobile) continue;
    if (!slot) {
      slot = document.createElement("span");
      slot.setAttribute(SORT_SLOT_ATTRIBUTE, "");
      slot.setAttribute(SORT_SLOT_OWNED_ATTRIBUTE, "true");
      slot.className = "contents";
      toolbar.insertBefore(slot, filterSurface.nextSibling);
    } else if (slot.hasAttribute(SORT_SLOT_OWNED_ATTRIBUTE)) {
      slot.style.display = "";
    }
    if (!slot.dataset.knowledgeTreeSortSlotId) {
      slot.dataset.knowledgeTreeSortSlotId = `sort-slot-${++sortSlotSequence}`;
    }
    slots.push(slot);
  }

  return slots;
}

function collectMobileModeSurfaces(): MobileModeSurface[] {
  const result: MobileModeSurface[] = [];
  const navigatorSurfaces = Array.from(document.querySelectorAll<HTMLElement>(MOBILE_NAVIGATOR_SELECTOR));

  for (const navigatorSurface of navigatorSurfaces) {
    const contentHost = navigatorSurface.parentElement;
    if (!(contentHost instanceof HTMLElement)) continue;

    let treeSlot = directChildWithAttribute(contentHost, MOBILE_TREE_SLOT_ATTRIBUTE);
    if (!treeSlot) {
      treeSlot = document.createElement("span");
      treeSlot.setAttribute(MOBILE_TREE_SLOT_ATTRIBUTE, "");
      treeSlot.className = "contents";
      contentHost.appendChild(treeSlot);
    }

    let id = navigatorSurface.dataset.mobileKnowledgeTreeModeSurfaceId;
    if (!id) {
      id = `mobile-tree-mode-${++mobileModeSurfaceSequence}`;
      navigatorSurface.dataset.mobileKnowledgeTreeModeSurfaceId = id;
    }

    result.push({ id, navigatorSurface, treeSlot });
  }

  return result;
}

function sameSlots(current: HTMLElement[], next: HTMLElement[]): boolean {
  return current.length === next.length && current.every((slot, index) => slot === next[index]);
}

function sameMobileModeSurfaces(current: MobileModeSurface[], next: MobileModeSurface[]): boolean {
  return current.length === next.length && current.every((surface, index) => (
    surface.navigatorSurface === next[index]?.navigatorSurface
    && surface.treeSlot === next[index]?.treeSlot
  ));
}

function MobileKnowledgeTreeModeSurface({ surface }: { surface: MobileModeSurface }) {
  const [mode, setMode] = useState<MobileKnowledgeTreeViewMode>(() => loadMobileKnowledgeTreeViewMode());
  const [compact, setCompact] = useState(() => loadMobileKnowledgeTreeCompact());

  useEffect(() => {
    const sync = (event: Event) => {
      const next = (event as CustomEvent<{ mode?: MobileKnowledgeTreeViewMode }>).detail?.mode;
      setMode(next || loadMobileKnowledgeTreeViewMode());
    };
    const syncStorage = (event: StorageEvent) => {
      if (event.key) setMode(loadMobileKnowledgeTreeViewMode());
    };
    window.addEventListener(MOBILE_KNOWLEDGE_TREE_VIEW_MODE_CHANGED_EVENT, sync);
    window.addEventListener("storage", syncStorage);
    return () => {
      window.removeEventListener(MOBILE_KNOWLEDGE_TREE_VIEW_MODE_CHANGED_EVENT, sync);
      window.removeEventListener("storage", syncStorage);
    };
  }, []);

  useEffect(() => {
    const syncCompact = (event: Event) => {
      const next = (event as CustomEvent<{ compact?: boolean }>).detail?.compact;
      setCompact(typeof next === "boolean" ? next : loadMobileKnowledgeTreeCompact());
    };
    const syncStorage = (event: StorageEvent) => {
      if (event.key === MOBILE_KNOWLEDGE_TREE_COMPACT_STORAGE_KEY) {
        setCompact(loadMobileKnowledgeTreeCompact());
      }
    };
    window.addEventListener(MOBILE_KNOWLEDGE_TREE_COMPACT_CHANGED_EVENT, syncCompact);
    window.addEventListener("storage", syncStorage);
    return () => {
      window.removeEventListener(MOBILE_KNOWLEDGE_TREE_COMPACT_CHANGED_EVENT, syncCompact);
      window.removeEventListener("storage", syncStorage);
    };
  }, []);

  useEffect(() => {
    surface.navigatorSurface.style.display = mode === "tree" ? "none" : "";
    return () => {
      surface.navigatorSurface.style.display = "";
    };
  }, [mode, surface.navigatorSurface]);

  return mode === "tree" && createPortal(
    <KnowledgeTreePanel
      variant="mobile"
      className={compact ? "nowen-mobile-tree-density" : undefined}
    />,
    surface.treeSlot,
    `${surface.id}:tree`,
  );
}

function mutationContainsRelevantSurface(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  return (
    node.matches(SIDEBAR_SEARCH_SURFACE_SELECTOR)
    || Boolean(node.querySelector(SIDEBAR_SEARCH_SURFACE_SELECTOR))
    || node.matches(MOBILE_NAVIGATOR_SELECTOR)
    || Boolean(node.querySelector(MOBILE_NAVIGATOR_SELECTOR))
    || node.hasAttribute(SORT_SLOT_ATTRIBUTE)
    || node.hasAttribute(MOBILE_TREE_SLOT_ATTRIBUTE)
    || Boolean(node.querySelector(`[${SORT_SLOT_ATTRIBUTE}], [${MOBILE_TREE_SLOT_ATTRIBUTE}]`))
  );
}

/**
 * 统一内容树上线后的侧栏入口兼容桥。
 *
 * - 退休与树筛选语义冲突的旧全文搜索框；
 * - 在统一树工具栏恢复排序入口；
 * - 应用设置中持久化的移动端目录浏览模式；
 * - 同时兼容桌面与移动 Sidebar 的挂载和工作区切换。
 *
 * 这个组件本身挂在 AppProvider 内，因此也作为依赖 AppContext 的轻量 runtime bridge
 * 宿主。NoteAppearanceBridge 必须放在这里或更深层，不能回到 main.tsx 的 Provider 外层。
 */
export default function SidebarSearchExperienceBridge() {
  const [sortSlots, setSortSlots] = useState<HTMLElement[]>([]);
  const [mobileModeSurfaces, setMobileModeSurfaces] = useState<MobileModeSurface[]>([]);

  useEffect(() => {
    const applyDocument = () => {
      applySidebarSearchExperience(document);
      const nextSortSlots = collectSortSlots();
      const nextMobileModeSurfaces = collectMobileModeSurfaces();
      setSortSlots((current) => sameSlots(current, nextSortSlots) ? current : nextSortSlots);
      setMobileModeSurfaces((current) => (
        sameMobileModeSurfaces(current, nextMobileModeSurfaces) ? current : nextMobileModeSurfaces
      ));
    };

    applyDocument();

    const observer = new MutationObserver((records) => {
      const relevant = records.some((record) => (
        record.type === "attributes"
        || Array.from(record.addedNodes).some(mutationContainsRelevantSurface)
        || Array.from(record.removedNodes).some(mutationContainsRelevantSurface)
      ));
      if (relevant) applyDocument();
    });
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["data-knowledge-tree-compact-toolbar"],
      childList: true,
      subtree: true,
    });

    window.addEventListener("nowen:workspace-changed", applyDocument);

    return () => {
      observer.disconnect();
      window.removeEventListener("nowen:workspace-changed", applyDocument);
    };
  }, []);

  useEffect(() => {
    // DOM-only focus state: do not put per-keystroke Markdown focus/layout data in React/AppContext.
    const handleFocusIn = (event: FocusEvent) => {
      const root = getFocusedMobileMarkdownRoot(event.target);
      if (!root) return;
      root.setAttribute("data-markdown-body-focused", "");
    };

    const handleFocusOut = (event: FocusEvent) => {
      if (!(event.target instanceof Element)) return;
      const root = event.target.closest<HTMLElement>('[data-markdown-mobile-editing-compact]');
      if (!root) return;
      root.removeAttribute("data-markdown-body-focused");
    };

    document.addEventListener("focusin", handleFocusIn, true);
    document.addEventListener("focusout", handleFocusOut, true);
    return () => {
      document.removeEventListener("focusin", handleFocusIn, true);
      document.removeEventListener("focusout", handleFocusOut, true);
      document.querySelectorAll<HTMLElement>('[data-markdown-body-focused]').forEach((root) => {
        root.removeAttribute("data-markdown-body-focused");
      });
    };
  }, []);

  return (
    <>
      <style data-mobile-markdown-keyboard-layout="">{MOBILE_MARKDOWN_KEYBOARD_LAYOUT_CSS}</style>
      <NoteAppearanceBridge />
      <TaskQuickCaptureBridge />
      {sortSlots.filter((slot) => slot.isConnected).map((slot) => createPortal(
        <KnowledgeTreeSortButton />,
        slot,
        slot.dataset.knowledgeTreeSortSlotId || getPortalHostKey(slot),
      ))}
      {mobileModeSurfaces.map((surface) => (
        <MobileKnowledgeTreeModeSurface key={surface.id} surface={surface} />
      ))}
    </>
  );
}
