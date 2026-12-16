import i18n from "i18next";

export const LEGACY_GLOBAL_SEARCH_SELECTOR = "[data-sidebar-search]";
export const KNOWLEDGE_TREE_FILTER_SELECTOR = "[data-knowledge-tree-search]";
export const SIDEBAR_SEARCH_SURFACE_SELECTOR =
  `${LEGACY_GLOBAL_SEARCH_SELECTOR},${KNOWLEDGE_TREE_FILTER_SELECTOR}`;

const RETIRED_MARKER = "sidebarSearchRetired";

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  if (descriptor?.set) {
    descriptor.set.call(input, value);
    return;
  }
  input.value = value;
}

function findInputs(root: ParentNode, selector: string): HTMLInputElement[] {
  const inputs = Array.from(root.querySelectorAll<HTMLInputElement>(selector));
  if (root instanceof HTMLInputElement && root.matches(selector)) {
    inputs.unshift(root);
  }
  return inputs;
}

/**
 * 收敛侧栏搜索入口：
 *
 * - 旧的“搜索笔记”输入框会切换全文搜索视图，与统一内容树筛选框紧邻后语义冲突；
 * - 全文搜索由内容树搜索框的范围切换、Cmd/Ctrl+K 和桌面端原生菜单共同承载；
 * - 内容树输入框默认负责当前树节点过滤，并通过范围控件显式区分全文搜索。
 *
 * 这里暂时保留旧输入节点供旧版 Sidebar 代码兼容，但从可见 UI 和键盘导航中退休。
 * Sidebar 后续拆除旧目录代码时，可以连同该兼容层一起删除。
 */
export function applySidebarSearchExperience(root: ParentNode = document): boolean {
  let changed = false;

  for (const legacyInput of findInputs(root, LEGACY_GLOBAL_SEARCH_SELECTOR)) {
    const row = legacyInput.parentElement?.parentElement;
    if (row instanceof HTMLElement && row.dataset.retiredSidebarSearchRow !== "true") {
      row.dataset.retiredSidebarSearchRow = "true";
      row.setAttribute("aria-hidden", "true");
      changed = true;
    }

    legacyInput.tabIndex = -1;
    legacyInput.setAttribute("aria-hidden", "true");

    if (legacyInput.dataset[RETIRED_MARKER] !== "true") {
      // 若升级发生在旧搜索仍有关键词的会话中，触发原有 React onChange，
      // 让 viewMode/searchQuery 一并回到默认状态，避免隐藏输入后无法退出搜索。
      if (legacyInput.value) {
        setNativeInputValue(legacyInput, "");
        legacyInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
      legacyInput.dataset[RETIRED_MARKER] = "true";
      changed = true;
    }
  }

  for (const treeFilter of findInputs(root, KNOWLEDGE_TREE_FILTER_SELECTOR)) {
    const filterSurface = treeFilter.parentElement;
    if (
      filterSurface instanceof HTMLElement
      && filterSurface.dataset.treeFilterSurface !== "true"
    ) {
      filterSurface.dataset.treeFilterSurface = "true";
      changed = true;
    }
    // 新版内容树会根据屏幕宽度和语言提供完整提示，兼容层只补齐旧版输入框。
    if (treeFilter.dataset.searchScope && treeFilter.placeholder
      && treeFilter.hasAttribute("aria-label") && treeFilter.hasAttribute("aria-description")
      && !treeFilter.hasAttribute("title")) continue;
    const contentScope = treeFilter.dataset.searchScope === "content";
    const placeholder = contentScope ? i18n.t("auditI18n.searchContentPlaceholder") : i18n.t("auditI18n.filterTreePlaceholder");
    const ariaLabel = contentScope ? i18n.t("auditI18n.searchContentLabel") : i18n.t("auditI18n.filterTreeLabel");
    const description = contentScope ? i18n.t("auditI18n.searchContentLabel") : i18n.t("auditI18n.filterTreeDescription");
    if (treeFilter.placeholder !== placeholder) {
      treeFilter.placeholder = placeholder;
      changed = true;
    }
    if (treeFilter.getAttribute("aria-label") !== ariaLabel) {
      treeFilter.setAttribute("aria-label", ariaLabel);
      changed = true;
    }
    if (treeFilter.getAttribute("aria-description") !== description) {
      treeFilter.setAttribute("aria-description", description);
      changed = true;
    }
    if (treeFilter.hasAttribute("title")) {
      treeFilter.removeAttribute("title");
      changed = true;
    }
    if (!treeFilter.dataset.searchScope) {
      treeFilter.dataset.searchScope = "tree";
      changed = true;
    }
  }

  return changed;
}
