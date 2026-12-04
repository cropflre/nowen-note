import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  SearchQuery,
  selectMatches,
  setSearchQuery,
} from "@codemirror/search";
import type { EditorState } from "@codemirror/state";
import { EditorView, type Panel, type ViewUpdate } from "@codemirror/view";

const MAX_COUNTED_MATCHES = 999;

export interface SearchMatchSummary {
  total: number;
  active: number;
  truncated: boolean;
  invalidRegexp: boolean;
}

export function countSearchMatches(
  state: EditorState,
  query: SearchQuery,
  limit = MAX_COUNTED_MATCHES,
): SearchMatchSummary {
  if (!query.search) {
    return { total: 0, active: 0, truncated: false, invalidRegexp: false };
  }
  if (!query.valid) {
    return { total: 0, active: 0, truncated: false, invalidRegexp: true };
  }

  let cursor: Iterator<{ from: number; to: number }>;
  try {
    cursor = query.getCursor(state);
  } catch {
    return { total: 0, active: 0, truncated: false, invalidRegexp: true };
  }

  const sel = state.selection.main;
  let total = 0;
  let active = 0;
  let truncated = false;

  while (true) {
    const next = cursor.next();
    if (next.done) break;
    total += 1;
    const { from, to } = next.value;
    if (active === 0 && from === sel.from && to === sel.to) {
      active = total;
    } else if (active === 0 && sel.empty && sel.from >= from && sel.from <= to) {
      active = total;
    }
    if (total > limit) {
      truncated = true;
      total = limit;
      break;
    }
  }

  return { total, active, truncated, invalidRegexp: false };
}

function createSvgIcon(paths: string, size = 14): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.1");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = paths;
  return svg;
}

const ICONS = {
  chevron: '<path d="m9 18 6-6-6-6"/>',
  search: '<circle cx="11" cy="11" r="7.5"/><path d="m20 20-3.8-3.8"/>',
  sparkle: '<path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z"/>',
  up: '<path d="m18 15-6-6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  selectAll: '<rect x="4" y="4" width="7" height="7" rx="1.8"/><rect x="13" y="4" width="7" height="7" rx="1.8"/><rect x="4" y="13" width="7" height="7" rx="1.8"/><rect x="13" y="13" width="7" height="7" rx="1.8"/>',
  replace: '<path d="M14 4h6v6"/><path d="M20 4 9 15"/><path d="M4 13v5a2 2 0 0 0 2 2h5"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
};

function phrase(view: EditorView, key: string, fallback: string): string {
  const translated = view.state.phrase(key);
  return translated === key ? fallback : translated;
}

function isZhUI(view: EditorView): boolean {
  return phrase(view, "Find", "Find") !== "Find";
}

function triggerPulse(el: HTMLElement, className: string): void {
  el.classList.remove(className);
  // 强制重排以重启微动效
  void el.offsetWidth;
  el.classList.add(className);
}

/**
 * 灵动、俏皮的 Markdown 查找替换浮岛面板（基于 @codemirror/search createPanel）。
 */
export function createMarkdownSearchPanel(view: EditorView): Panel {
  const dom = document.createElement("div");
  dom.className = "cm-search nowen-md-search-shell";
  dom.setAttribute("role", "search");

  const card = document.createElement("div");
  card.className = "nowen-md-search-island";
  dom.appendChild(card);

  // ---- 第一行：查找主条 ----
  const findRow = document.createElement("div");
  findRow.className = "nowen-md-search-row";
  card.appendChild(findRow);

  // 展开/收起替换行按钮
  const expandBtn = document.createElement("button");
  expandBtn.type = "button";
  expandBtn.className = "nowen-md-search-icon-btn nowen-md-search-expand";
  expandBtn.appendChild(createSvgIcon(ICONS.chevron, 14));
  findRow.appendChild(expandBtn);

  // 搜索输入胶囊
  const inputWrap = document.createElement("div");
  inputWrap.className = "nowen-md-search-input-pill";
  findRow.appendChild(inputWrap);

  const searchLead = document.createElement("span");
  searchLead.className = "nowen-md-search-lead";
  searchLead.appendChild(createSvgIcon(ICONS.search, 14));
  inputWrap.appendChild(searchLead);

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.name = "search";
  searchInput.className = "nowen-md-search-input";
  searchInput.setAttribute("main-field", "true");
  searchInput.setAttribute("autocomplete", "off");
  searchInput.setAttribute("spellcheck", "false");
  inputWrap.appendChild(searchInput);

  const countBadge = document.createElement("span");
  countBadge.className = "nowen-md-search-count";
  countBadge.setAttribute("aria-live", "polite");
  inputWrap.appendChild(countBadge);

  // 选项切换组：Aa / ab / .*
  const flagsGroup = document.createElement("div");
  flagsGroup.className = "nowen-md-search-flags";
  findRow.appendChild(flagsGroup);

  const createFlagButton = (name: "case" | "word" | "re", labelText: string) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.name = name;
    btn.className = "nowen-md-search-flag";
    btn.textContent = labelText;
    btn.setAttribute("aria-pressed", "false");
    flagsGroup.appendChild(btn);
    return btn;
  };

  const caseBtn = createFlagButton("case", "Aa");
  const wordBtn = createFlagButton("word", "ab");
  const regexpBtn = createFlagButton("re", ".*");

  const divider = document.createElement("span");
  divider.className = "nowen-md-search-divider";
  divider.setAttribute("aria-hidden", "true");
  findRow.appendChild(divider);

  // 导航与操作组：上一个 / 下一个 / 全选 / 关闭
  const navGroup = document.createElement("div");
  navGroup.className = "nowen-md-search-nav";
  findRow.appendChild(navGroup);

  const createIconAction = (name: string, iconPaths: string, extraClass = "") => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.name = name;
    btn.className = `nowen-md-search-icon-btn ${extraClass}`.trim();
    btn.appendChild(createSvgIcon(iconPaths, 14));
    navGroup.appendChild(btn);
    return btn;
  };

  const prevBtn = createIconAction("prev", ICONS.up);
  const nextBtn = createIconAction("next", ICONS.down);
  const selectBtn = createIconAction("select", ICONS.selectAll, "nowen-md-search-select-all");
  const closeBtn = createIconAction("close", ICONS.close, "nowen-md-search-close");

  // ---- 第二行：可折叠替换抽屉 ----
  const replaceDrawer = document.createElement("div");
  replaceDrawer.className = "nowen-md-search-replace-drawer";
  replaceDrawer.hidden = true;
  card.appendChild(replaceDrawer);

  const replaceRow = document.createElement("div");
  replaceRow.className = "nowen-md-search-row nowen-md-search-row--replace";
  replaceDrawer.appendChild(replaceRow);

  const replaceLead = document.createElement("span");
  replaceLead.className = "nowen-md-search-replace-lead";
  replaceLead.appendChild(createSvgIcon(ICONS.replace, 13));
  replaceRow.appendChild(replaceLead);

  const replaceInputWrap = document.createElement("div");
  replaceInputWrap.className = "nowen-md-search-input-pill nowen-md-search-input-pill--replace";
  replaceRow.appendChild(replaceInputWrap);

  const replaceInput = document.createElement("input");
  replaceInput.type = "text";
  replaceInput.name = "replace";
  replaceInput.className = "nowen-md-search-input";
  replaceInput.setAttribute("autocomplete", "off");
  replaceInput.setAttribute("spellcheck", "false");
  replaceInputWrap.appendChild(replaceInput);

  const replaceActions = document.createElement("div");
  replaceActions.className = "nowen-md-search-replace-actions";
  replaceRow.appendChild(replaceActions);

  const replaceBtn = document.createElement("button");
  replaceBtn.type = "button";
  replaceBtn.name = "replace";
  replaceBtn.className = "nowen-md-search-action-pill";
  replaceActions.appendChild(replaceBtn);

  const replaceAllBtn = document.createElement("button");
  replaceAllBtn.type = "button";
  replaceAllBtn.name = "replaceAll";
  replaceAllBtn.className = "nowen-md-search-action-pill nowen-md-search-action-pill--primary";
  replaceActions.appendChild(replaceAllBtn);

  // ---- 状态与同步 ----
  let query = getSearchQuery(view.state);
  let replaceExpanded = false;
  let composing = false;
  let lastBadgeKey = "";

  const updateLabels = () => {
    const zh = isZhUI(view);
    const findLabel = phrase(view, "Find", zh ? "查找" : "Find");
    const replaceLabel = phrase(view, "Replace", zh ? "替换" : "Replace");
    const prevLabel = phrase(view, "previous", zh ? "上一个" : "Previous");
    const nextLabel = phrase(view, "next", zh ? "下一个" : "Next");
    const allLabel = phrase(view, "all", zh ? "全选匹配" : "Select all");
    const caseLabel = phrase(view, "match case", zh ? "区分大小写" : "Match case");
    const wordLabel = phrase(view, "by word", zh ? "全词匹配" : "Whole word");
    const regexpLabel = phrase(view, "regexp", zh ? "正则表达式" : "Regular expression");
    const closeLabel = phrase(view, "close", zh ? "关闭" : "Close");
    const replaceOneLabel = phrase(view, "replace", zh ? "替换" : "Replace");
    const replaceAllLabel = phrase(view, "replace all", zh ? "全部替换" : "Replace all");

    dom.setAttribute("aria-label", zh ? "文档内查找与替换" : "Find and replace");
    searchInput.placeholder = zh ? "找点什么… (Enter 下一个)" : `${findLabel}…`;
    searchInput.setAttribute("aria-label", findLabel);
    replaceInput.placeholder = zh ? "替换为…" : `${replaceLabel}…`;
    replaceInput.setAttribute("aria-label", replaceLabel);

    expandBtn.title = replaceExpanded
      ? (zh ? "收起替换" : "Hide replace")
      : (zh ? "展开替换" : "Show replace");
    expandBtn.setAttribute("aria-label", expandBtn.title);
    expandBtn.setAttribute("aria-expanded", replaceExpanded ? "true" : "false");

    caseBtn.title = caseLabel;
    caseBtn.setAttribute("aria-label", caseLabel);
    wordBtn.title = wordLabel;
    wordBtn.setAttribute("aria-label", wordLabel);
    regexpBtn.title = regexpLabel;
    regexpBtn.setAttribute("aria-label", regexpLabel);

    prevBtn.title = `${prevLabel} (Shift+Enter)`;
    prevBtn.setAttribute("aria-label", prevLabel);
    nextBtn.title = `${nextLabel} (Enter)`;
    nextBtn.setAttribute("aria-label", nextLabel);
    selectBtn.title = allLabel;
    selectBtn.setAttribute("aria-label", allLabel);
    closeBtn.title = `${closeLabel} (Esc)`;
    closeBtn.setAttribute("aria-label", closeLabel);

    replaceBtn.textContent = replaceOneLabel;
    replaceAllBtn.textContent = replaceAllLabel;

    const readOnly = view.state.readOnly;
    expandBtn.hidden = readOnly;
    if (readOnly && replaceExpanded) {
      replaceExpanded = false;
      replaceDrawer.hidden = true;
      card.classList.remove("is-replace-open");
    }
  };

  const syncFromState = (animateBadge = false) => {
    const nextQuery = getSearchQuery(view.state);
    query = nextQuery;

    if (!composing && searchInput.value !== query.search) {
      searchInput.value = query.search;
    }
    if (replaceInput.value !== query.replace) {
      replaceInput.value = query.replace;
    }

    caseBtn.setAttribute("aria-pressed", query.caseSensitive ? "true" : "false");
    wordBtn.setAttribute("aria-pressed", query.wholeWord ? "true" : "false");
    regexpBtn.setAttribute("aria-pressed", query.regexp ? "true" : "false");

    const summary = countSearchMatches(view.state, query);
    const hasSearch = Boolean(query.search);
    const hasMatches = summary.total > 0;

    inputWrap.classList.toggle("is-empty-miss", hasSearch && !hasMatches && !summary.invalidRegexp);
    inputWrap.classList.toggle("is-invalid-regex", summary.invalidRegexp);
    inputWrap.classList.toggle("has-matches", hasMatches);

    prevBtn.disabled = !hasMatches;
    nextBtn.disabled = !hasMatches;
    selectBtn.disabled = !hasMatches;
    replaceBtn.disabled = !hasMatches || view.state.readOnly;
    replaceAllBtn.disabled = !hasMatches || view.state.readOnly;

    let badgeText = "";
    if (summary.invalidRegexp) {
      badgeText = isZhUI(view) ? "正则?" : "Regex?";
    } else if (hasSearch) {
      const totalStr = summary.truncated ? `${summary.total}+` : String(summary.total);
      badgeText = hasMatches
        ? `${summary.active > 0 ? summary.active : 1}/${totalStr}`
        : (isZhUI(view) ? "0 命中" : "0/0");
    }

    countBadge.textContent = badgeText;
    countBadge.hidden = !badgeText;
    countBadge.classList.toggle("is-zero", hasSearch && !hasMatches && !summary.invalidRegexp);
    countBadge.classList.toggle("is-error", summary.invalidRegexp);

    const badgeKey = `${badgeText}:${summary.active}`;
    if (animateBadge && badgeKey !== lastBadgeKey) {
      if (hasMatches) {
        triggerPulse(countBadge, "is-bouncing");
      } else if (hasSearch && !summary.invalidRegexp) {
        triggerPulse(inputWrap, "is-wiggling");
      }
    }
    lastBadgeKey = badgeKey;
  };

  const commitQuery = (patch: Partial<{
    search: string;
    replace: string;
    caseSensitive: boolean;
    wholeWord: boolean;
    regexp: boolean;
  }>, autoJump = false) => {
    const next = new SearchQuery({
      search: patch.search ?? searchInput.value,
      replace: patch.replace ?? replaceInput.value,
      caseSensitive: patch.caseSensitive ?? query.caseSensitive,
      wholeWord: patch.wholeWord ?? query.wholeWord,
      regexp: patch.regexp ?? query.regexp,
    });
    if (!next.eq(query)) {
      query = next;
      view.dispatch({ effects: setSearchQuery.of(next) });
    }
    if (autoJump && next.search && next.valid) {
      // 如果当前选区已经命中则保持，否则自动定位到下一个匹配项
      const summary = countSearchMatches(view.state, next);
      if (summary.total > 0 && summary.active === 0) {
        findNext(view);
      }
    }
    syncFromState(true);
  };

  const setReplaceOpen = (open: boolean) => {
    if (view.state.readOnly) return;
    replaceExpanded = open;
    replaceDrawer.hidden = !open;
    card.classList.toggle("is-replace-open", open);
    updateLabels();
    if (open) {
      requestAnimationFrame(() => {
        replaceInput.focus();
        replaceInput.select();
      });
    }
  };

  // ---- 事件监听 ----
  expandBtn.addEventListener("click", () => {
    setReplaceOpen(!replaceExpanded);
  });

  searchInput.addEventListener("compositionstart", () => {
    composing = true;
  });
  searchInput.addEventListener("compositionend", () => {
    composing = false;
    commitQuery({ search: searchInput.value }, true);
  });
  searchInput.addEventListener("input", () => {
    if (composing) return;
    commitQuery({ search: searchInput.value }, true);
  });
  searchInput.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      commitQuery({ search: searchInput.value });
      if (event.shiftKey) findPrevious(view);
      else findNext(view);
      syncFromState(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeSearchPanel(view);
      view.focus();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "h") {
      event.preventDefault();
      setReplaceOpen(!replaceExpanded);
    }
  });

  replaceInput.addEventListener("input", () => {
    commitQuery({ replace: replaceInput.value });
  });
  replaceInput.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      commitQuery({ replace: replaceInput.value });
      if (event.metaKey || event.ctrlKey) replaceAll(view);
      else replaceNext(view);
      syncFromState(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeSearchPanel(view);
      view.focus();
    }
  });

  caseBtn.addEventListener("click", () => {
    commitQuery({ caseSensitive: !query.caseSensitive }, true);
  });
  wordBtn.addEventListener("click", () => {
    commitQuery({ wholeWord: !query.wholeWord }, true);
  });
  regexpBtn.addEventListener("click", () => {
    commitQuery({ regexp: !query.regexp }, true);
  });

  prevBtn.addEventListener("click", () => {
    findPrevious(view);
    syncFromState(true);
  });
  nextBtn.addEventListener("click", () => {
    findNext(view);
    syncFromState(true);
  });
  selectBtn.addEventListener("click", () => {
    selectMatches(view);
    view.focus();
  });
  replaceBtn.addEventListener("click", () => {
    commitQuery({ replace: replaceInput.value });
    replaceNext(view);
    syncFromState(true);
  });
  replaceAllBtn.addEventListener("click", () => {
    commitQuery({ replace: replaceInput.value });
    replaceAll(view);
    syncFromState(true);
  });
  closeBtn.addEventListener("click", () => {
    closeSearchPanel(view);
    view.focus();
  });

  updateLabels();
  syncFromState(false);

  return {
    top: true,
    dom,
    mount() {
      searchInput.focus();
      searchInput.select();
    },
    update(update: ViewUpdate) {
      const queryChanged = update.transactions.some((tr) =>
        tr.effects.some((effect) => effect.is(setSearchQuery)),
      );
      if (queryChanged || update.docChanged || update.selectionSet || update.state.readOnly !== update.startState.readOnly) {
        updateLabels();
        syncFromState(queryChanged);
      }
    },
  };
}

/**
 * NOWEN 灵动俏皮风格 Markdown 搜索浮岛主题样式（兼容亮/暗双色与低动效回退）。
 */
export const markdownSearchPanelTheme = EditorView.theme({
  "@keyframes nowenMdSearchPopIn": {
    "0%": {
      opacity: "0",
      transform: "translateY(-10px) scale(0.95)",
    },
    "65%": {
      opacity: "1",
      transform: "translateY(2px) scale(1.012)",
    },
    "100%": {
      opacity: "1",
      transform: "translateY(0) scale(1)",
    },
  },
  "@keyframes nowenMdSearchCountPop": {
    "0%": { transform: "scale(0.86)" },
    "55%": { transform: "scale(1.1)" },
    "100%": { transform: "scale(1)" },
  },
  "@keyframes nowenMdSearchWiggle": {
    "0%, 100%": { transform: "translateX(0)" },
    "22%": { transform: "translateX(-4px)" },
    "50%": { transform: "translateX(3.5px)" },
    "76%": { transform: "translateX(-2px)" },
  },
  ".cm-panels": {
    color: "var(--color-text-primary, #111827)",
    backgroundColor: "transparent",
    zIndex: "20",
  },
  ".cm-panels-top": {
    borderBottom: "none",
    backgroundColor: "transparent",
    pointerEvents: "none",
  },
  ".cm-panel.nowen-md-search-shell": {
    display: "flex",
    justifyContent: "flex-end",
    padding: "10px 18px 8px 18px",
    backgroundColor: "transparent",
    pointerEvents: "none",
  },
  ".nowen-md-search-island": {
    pointerEvents: "auto",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    maxWidth: "100%",
    padding: "7px 9px",
    borderRadius: "18px",
    border: "1px solid var(--color-border, #e5e7eb)",
    backgroundColor: "var(--color-elevated, #ffffff)",
    backdropFilter: "blur(18px) saturate(175%)",
    WebkitBackdropFilter: "blur(18px) saturate(175%)",
    boxShadow:
      "0 12px 32px -10px rgba(15, 23, 42, 0.16), 0 2px 8px -2px rgba(59, 130, 246, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.55)",
    fontSize: "13px",
    lineHeight: "1",
    transformOrigin: "top right",
    animation: "nowenMdSearchPopIn 280ms cubic-bezier(0.34, 1.56, 0.64, 1)",
    transition: "box-shadow 180ms ease, border-color 180ms ease",
  },
  ".dark & .nowen-md-search-island": {
    borderColor: "var(--color-border, #30363d)",
    backgroundColor: "var(--color-elevated, #1c2333)",
    boxShadow:
      "0 14px 36px -10px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(88, 166, 255, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.06)",
  },
  "@supports (color: color-mix(in srgb, red 50%, transparent))": {
    ".nowen-md-search-island": {
      borderColor: "color-mix(in srgb, var(--color-accent-primary, #3b82f6) 20%, var(--color-border, #e5e7eb))",
      backgroundColor: "color-mix(in srgb, var(--color-elevated, #ffffff) 88%, transparent)",
    },
    ".dark & .nowen-md-search-island": {
      borderColor: "color-mix(in srgb, var(--color-accent-primary, #58a6ff) 28%, var(--color-border, #30363d))",
      backgroundColor: "color-mix(in srgb, var(--color-elevated, #1c2333) 86%, transparent)",
    },
  },
  ".nowen-md-search-island:focus-within": {
    borderColor: "color-mix(in srgb, var(--color-accent-primary, #3b82f6) 48%, var(--color-border, #e5e7eb))",
    boxShadow:
      "0 16px 38px -12px rgba(59, 130, 246, 0.24), 0 0 0 3px color-mix(in srgb, var(--color-accent-primary, #3b82f6) 12%, transparent)",
  },
  ".nowen-md-search-row": {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "5px",
  },
  ".nowen-md-search-row--replace": {
    paddingLeft: "2px",
  },
  ".nowen-md-search-expand": {
    transition: "transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1), background-color 140ms ease, color 140ms ease",
  },
  ".nowen-md-search-island.is-replace-open .nowen-md-search-expand": {
    transform: "rotate(90deg)",
    color: "var(--color-accent-primary, #3b82f6)",
    backgroundColor: "color-mix(in srgb, var(--color-accent-primary, #3b82f6) 12%, transparent)",
  },
  ".nowen-md-search-input-pill": {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    height: "32px",
    minWidth: "185px",
    width: "clamp(190px, 24vw, 255px)",
    padding: "0 6px 0 10px",
    borderRadius: "999px",
    border: "1px solid var(--color-border, #e5e7eb)",
    backgroundColor: "color-mix(in srgb, var(--color-surface, #f9fafb) 88%, var(--color-bg, #ffffff))",
    transition: "border-color 160ms ease, background-color 160ms ease, box-shadow 160ms ease",
  },
  ".nowen-md-search-input-pill:focus-within": {
    borderColor: "var(--color-accent-primary, #3b82f6)",
    backgroundColor: "var(--color-bg, #ffffff)",
    boxShadow: "0 0 0 3px color-mix(in srgb, var(--color-accent-primary, #3b82f6) 14%, transparent)",
  },
  ".nowen-md-search-input-pill.is-empty-miss": {
    borderColor: "color-mix(in srgb, var(--color-accent-danger, #ef4444) 55%, var(--color-border, #e5e7eb))",
  },
  ".nowen-md-search-input-pill.is-invalid-regex": {
    borderColor: "color-mix(in srgb, var(--color-accent-warning, #f59e0b) 65%, var(--color-border, #e5e7eb))",
  },
  ".nowen-md-search-input-pill.is-wiggling": {
    animation: "nowenMdSearchWiggle 320ms ease-in-out",
  },
  ".nowen-md-search-input-pill--replace": {
    width: "clamp(170px, 22vw, 236px)",
    paddingLeft: "12px",
  },
  ".nowen-md-search-lead": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    color: "var(--color-text-tertiary, #9ca3af)",
    flexShrink: "0",
    transition: "transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1), color 160ms ease",
  },
  ".nowen-md-search-input-pill:focus-within .nowen-md-search-lead": {
    color: "var(--color-accent-primary, #3b82f6)",
    transform: "rotate(-12deg) scale(1.08)",
  },
  ".nowen-md-search-input-pill.has-matches .nowen-md-search-lead": {
    color: "var(--color-accent-primary, #3b82f6)",
  },
  ".nowen-md-search-input": {
    flex: "1 1 auto",
    minWidth: "0",
    width: "100%",
    height: "100%",
    border: "none",
    outline: "none",
    backgroundColor: "transparent",
    color: "var(--color-text-primary, #111827)",
    font: "inherit",
    fontSize: "13px",
    lineHeight: "normal",
    padding: "0",
    margin: "0",
  },
  ".nowen-md-search-input::placeholder": {
    color: "var(--color-text-tertiary, #9ca3af)",
  },
  ".nowen-md-search-count": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: "0",
    height: "20px",
    padding: "0 7px",
    borderRadius: "999px",
    fontSize: "11px",
    fontWeight: "600",
    fontFamily: "ui-monospace, 'JetBrains Mono', SFMono-Regular, Menlo, monospace",
    fontVariantNumeric: "tabular-nums",
    color: "var(--color-accent-primary, #3b82f6)",
    backgroundColor: "color-mix(in srgb, var(--color-accent-primary, #3b82f6) 13%, transparent)",
    whiteSpace: "nowrap",
  },
  ".nowen-md-search-count.is-bouncing": {
    animation: "nowenMdSearchCountPop 240ms cubic-bezier(0.34, 1.56, 0.64, 1)",
  },
  ".nowen-md-search-count.is-zero": {
    color: "var(--color-accent-danger, #ef4444)",
    backgroundColor: "color-mix(in srgb, var(--color-accent-danger, #ef4444) 12%, transparent)",
  },
  ".nowen-md-search-count.is-error": {
    color: "var(--color-accent-warning, #f59e0b)",
    backgroundColor: "color-mix(in srgb, var(--color-accent-warning, #f59e0b) 16%, transparent)",
  },
  ".nowen-md-search-flags": {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    padding: "2px",
    borderRadius: "999px",
    backgroundColor: "color-mix(in srgb, var(--color-surface, #f9fafb) 85%, transparent)",
    border: "1px solid color-mix(in srgb, var(--color-border, #e5e7eb) 85%, transparent)",
  },
  ".nowen-md-search-flag": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: "26px",
    height: "26px",
    padding: "0 6px",
    border: "none",
    borderRadius: "999px",
    backgroundColor: "transparent",
    color: "var(--color-text-secondary, #6b7280)",
    fontFamily: "ui-monospace, 'JetBrains Mono', SFMono-Regular, Menlo, monospace",
    fontSize: "11.5px",
    fontWeight: "600",
    cursor: "pointer",
    transition: "transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1), background-color 140ms ease, color 140ms ease, box-shadow 140ms ease",
  },
  ".nowen-md-search-flag[name=word]": {
    textDecoration: "underline",
    textUnderlineOffset: "2px",
  },
  ".nowen-md-search-flag:hover": {
    color: "var(--color-text-primary, #111827)",
    backgroundColor: "var(--color-hover, #f3f4f6)",
  },
  ".nowen-md-search-flag:active": {
    transform: "scale(0.9)",
  },
  ".nowen-md-search-flag[aria-pressed=true]": {
    color: "#ffffff",
    background: "linear-gradient(135deg, var(--color-accent-primary, #3b82f6), color-mix(in srgb, var(--color-accent-primary, #3b82f6) 72%, #8b5cf6))",
    boxShadow: "0 3px 10px -2px color-mix(in srgb, var(--color-accent-primary, #3b82f6) 45%, transparent)",
  },
  ".nowen-md-search-divider": {
    width: "1px",
    height: "18px",
    margin: "0 1px",
    backgroundColor: "var(--color-border, #e5e7eb)",
    opacity: "0.75",
  },
  ".nowen-md-search-nav": {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
  },
  ".nowen-md-search-icon-btn": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "28px",
    height: "28px",
    padding: "0",
    border: "none",
    borderRadius: "999px",
    backgroundColor: "transparent",
    color: "var(--color-text-secondary, #6b7280)",
    cursor: "pointer",
    transition: "transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1), background-color 140ms ease, color 140ms ease",
  },
  ".nowen-md-search-icon-btn:hover:not(:disabled)": {
    color: "var(--color-text-primary, #111827)",
    backgroundColor: "var(--color-hover, #f3f4f6)",
    transform: "translateY(-1px)",
  },
  ".nowen-md-search-icon-btn:active:not(:disabled)": {
    transform: "scale(0.9)",
  },
  ".nowen-md-search-icon-btn:disabled": {
    opacity: "0.32",
    cursor: "not-allowed",
  },
  ".nowen-md-search-select-all:hover:not(:disabled)": {
    color: "var(--color-accent-primary, #3b82f6)",
    backgroundColor: "color-mix(in srgb, var(--color-accent-primary, #3b82f6) 12%, transparent)",
  },
  ".nowen-md-search-close:hover": {
    color: "var(--color-accent-danger, #ef4444)",
    backgroundColor: "color-mix(in srgb, var(--color-accent-danger, #ef4444) 10%, transparent)",
    transform: "rotate(90deg)",
  },
  ".nowen-md-search-replace-drawer": {
    paddingTop: "6px",
    borderTop: "1px dashed color-mix(in srgb, var(--color-border, #e5e7eb) 85%, transparent)",
    animation: "nowenMdSearchPopIn 220ms cubic-bezier(0.34, 1.56, 0.64, 1)",
  },
  ".nowen-md-search-replace-lead": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "26px",
    height: "26px",
    color: "var(--color-accent-primary, #3b82f6)",
    opacity: "0.8",
    flexShrink: "0",
  },
  ".nowen-md-search-replace-actions": {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
  },
  ".nowen-md-search-action-pill": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    height: "28px",
    padding: "0 11px",
    borderRadius: "999px",
    border: "1px solid var(--color-border, #e5e7eb)",
    backgroundColor: "var(--color-bg, #ffffff)",
    color: "var(--color-text-secondary, #6b7280)",
    fontSize: "12px",
    fontWeight: "500",
    cursor: "pointer",
    whiteSpace: "nowrap",
    transition: "transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1), background-color 140ms ease, color 140ms ease, border-color 140ms ease, box-shadow 140ms ease",
  },
  ".nowen-md-search-action-pill:hover:not(:disabled)": {
    color: "var(--color-accent-primary, #3b82f6)",
    borderColor: "color-mix(in srgb, var(--color-accent-primary, #3b82f6) 45%, var(--color-border, #e5e7eb))",
    backgroundColor: "color-mix(in srgb, var(--color-accent-primary, #3b82f6) 8%, var(--color-bg, #ffffff))",
    transform: "translateY(-1px)",
  },
  ".nowen-md-search-action-pill:active:not(:disabled)": {
    transform: "scale(0.94)",
  },
  ".nowen-md-search-action-pill:disabled": {
    opacity: "0.38",
    cursor: "not-allowed",
  },
  ".nowen-md-search-action-pill--primary": {
    borderColor: "transparent",
    color: "#ffffff",
    background: "linear-gradient(135deg, var(--color-accent-primary, #3b82f6), color-mix(in srgb, var(--color-accent-primary, #3b82f6) 72%, #8b5cf6))",
    boxShadow: "0 4px 12px -3px color-mix(in srgb, var(--color-accent-primary, #3b82f6) 48%, transparent)",
  },
  ".nowen-md-search-action-pill--primary:hover:not(:disabled)": {
    color: "#ffffff",
    borderColor: "transparent",
    filter: "brightness(1.06)",
    boxShadow: "0 6px 16px -3px color-mix(in srgb, var(--color-accent-primary, #3b82f6) 56%, transparent)",
  },
  // 灵动果冻感正文命中高亮
  ".cm-searchMatch": {
    borderRadius: "5px",
    padding: "0 1px",
    backgroundColor: "rgba(59, 130, 246, 0.16)",
    boxShadow: "inset 0 -1.5px 0 rgba(59, 130, 246, 0.52)",
  },
  ".cm-searchMatch.cm-searchMatch-selected": {
    borderRadius: "5px",
    backgroundColor: "rgba(245, 158, 11, 0.3)",
    boxShadow: "0 0 0 1.5px rgba(245, 158, 11, 0.45), inset 0 -2px 0 rgba(217, 119, 6, 0.85)",
  },
  "@media (max-width: 720px)": {
    ".cm-panel.nowen-md-search-shell": {
      justifyContent: "stretch",
      padding: "8px 10px 6px 10px",
    },
    ".nowen-md-search-island": {
      width: "100%",
      borderRadius: "16px",
      padding: "7px 8px",
    },
    ".nowen-md-search-input-pill": {
      flex: "1 1 140px",
      width: "auto",
      minWidth: "120px",
    },
    ".nowen-md-search-input-pill--replace": {
      flex: "1 1 130px",
      width: "auto",
    },
    ".nowen-md-search-divider": {
      display: "none",
    },
  },
  "@media (prefers-reduced-motion: reduce)": {
    ".nowen-md-search-island, .nowen-md-search-replace-drawer, .nowen-md-search-count.is-bouncing, .nowen-md-search-input-pill.is-wiggling": {
      animation: "none !important",
    },
    ".nowen-md-search-expand, .nowen-md-search-lead, .nowen-md-search-flag, .nowen-md-search-icon-btn, .nowen-md-search-action-pill": {
      transition: "none !important",
    },
  },
});
