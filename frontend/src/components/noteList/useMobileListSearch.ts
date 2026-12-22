import React, { useEffect, useCallback, useState, useRef } from "react";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";
import {
  MOBILE_LITE_CLOSE_SEARCH_EVENT,
  MOBILE_LITE_OPEN_SEARCH_EVENT,
  MOBILE_LITE_SCROLL_LIST_TOP_EVENT,
  MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT,
} from "@/lib/mobileLiteMode";
import { getCurrentWorkspace } from "@/lib/api";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { findNoteListViewport } from "./listPosition";
import { EMPTY_SEARCH_FILTERS, recallMobileSearch, rememberMobileSearch, type MobileSearchFilters, type ViewBeforeSearch } from "./mobileSearchFilters";
import type { ListState, ListActions } from "./types";

interface MobileListSearchOptions {
  mobileLiteActive: boolean;
  state: ListState;
  actions: ListActions;
  scrollAreaRef: React.RefObject<HTMLDivElement | null>;
}

export function useMobileListSearch({ mobileLiteActive, state, actions, scrollAreaRef }: MobileListSearchOptions) {
  const sessionScope = `${getOfflineQueueStorageKey()}|${getCurrentWorkspace()}`;
  // 从结果打开笔记再返回时列表会重新挂载，接着刚才的搜索继续。
  const [resumed] = useState(() => state.viewMode === "search" ? recallMobileSearch(sessionScope) : null);
  const [liteSearchOpen, setLiteSearchOpen] = useState(!!resumed);
  const [liteSearchText, setLiteSearchText] = useState(resumed ? state.searchQuery : "");
  const [searchFilters, setSearchFilters] = useState<MobileSearchFilters>(resumed?.filters ?? EMPTY_SEARCH_FILTERS);
  const liteSearchInputRef = useRef<HTMLInputElement | null>(null);
  const previousViewBeforeLiteSearchRef = useRef<ViewBeforeSearch>(resumed?.previousView ?? "all");
  const isMobileInlineSearchActive = liteSearchOpen || (mobileLiteActive && state.viewMode === "search");

  const openMobileInlineSearch = useCallback(() => {
    if (state.viewMode === "all" || state.viewMode === "notebook" || state.viewMode === "favorites" || state.viewMode === "tag") {
      previousViewBeforeLiteSearchRef.current = state.viewMode;
    }
    setLiteSearchText(state.viewMode === "search" ? state.searchQuery : "");
    setLiteSearchOpen(true);
    requestAnimationFrame(() => {
      liteSearchInputRef.current?.focus();
    });
  }, [state.searchQuery, state.viewMode]);

  const closeLiteSearch = useCallback(() => {
    setLiteSearchOpen(false);
    setLiteSearchText("");
    setSearchFilters(EMPTY_SEARCH_FILTERS);
    window.dispatchEvent(new CustomEvent(MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT, { detail: { focused: false } }));
    if (state.viewMode === "search" || state.searchQuery) {
      actions.setSearchQuery("");
      const fallbackView = previousViewBeforeLiteSearchRef.current === "notebook" && !state.selectedNotebookId
        ? "all"
        : previousViewBeforeLiteSearchRef.current;
      actions.setViewMode(fallbackView);
    }
  }, [actions, state.searchQuery, state.selectedNotebookId, state.viewMode]);

  useEffect(() => {
    const onOpenSearch = () => openMobileInlineSearch();
    const onCloseSearch = () => {
      setLiteSearchOpen(false);
      setLiteSearchText("");
      setSearchFilters(EMPTY_SEARCH_FILTERS);
      window.dispatchEvent(new CustomEvent(MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT, { detail: { focused: false } }));
    };
    const onScrollTop = () => {
      findNoteListViewport(scrollAreaRef.current)?.scrollTo({ top: 0, behavior: "smooth" });
    };
    window.addEventListener(MOBILE_LITE_OPEN_SEARCH_EVENT, onOpenSearch);
    window.addEventListener(MOBILE_LITE_CLOSE_SEARCH_EVENT, onCloseSearch);
    window.addEventListener(MOBILE_LITE_SCROLL_LIST_TOP_EVENT, onScrollTop);
    return () => {
      window.removeEventListener(MOBILE_LITE_OPEN_SEARCH_EVENT, onOpenSearch);
      window.removeEventListener(MOBILE_LITE_CLOSE_SEARCH_EVENT, onCloseSearch);
      window.removeEventListener(MOBILE_LITE_SCROLL_LIST_TOP_EVENT, onScrollTop);
    };
  }, [openMobileInlineSearch, scrollAreaRef]);

  useEffect(() => {
    if (!isMobileInlineSearchActive) return;
    return registerMobileBackHandler("sheet", () => {
      closeLiteSearch();
      return true;
    });
  }, [closeLiteSearch, isMobileInlineSearchActive]);

  // 精简模式里从目录面板发起的搜索也显示在同一个输入框里，否则框是空的，输入也不生效。
  useEffect(() => {
    if (liteSearchOpen || !isMobileInlineSearchActive) return;
    setLiteSearchText(state.searchQuery);
    setLiteSearchOpen(true);
  }, [isMobileInlineSearchActive, liteSearchOpen, state.searchQuery]);

  useEffect(() => {
    rememberMobileSearch(liteSearchOpen ? { scope: sessionScope, previousView: previousViewBeforeLiteSearchRef.current, filters: searchFilters } : null);
  }, [liteSearchOpen, searchFilters, sessionScope]);

  // 目录和标签只属于当前空间，换空间后不沿用。
  const filterScopeRef = useRef(sessionScope);
  useEffect(() => {
    if (filterScopeRef.current === sessionScope) return;
    filterScopeRef.current = sessionScope;
    setSearchFilters(EMPTY_SEARCH_FILTERS);
  }, [sessionScope]);

  // 没输入关键字时，选了筛选条件也直接列出符合的内容。
  const changeSearchFilters = useCallback((filters: MobileSearchFilters) => {
    setSearchFilters(filters);
    if (state.viewMode !== "search") {
      actions.setSearchQuery(liteSearchText.trim());
      actions.setViewMode("search");
    }
  }, [actions, liteSearchText, state.viewMode]);

  useEffect(() => {
    if (!liteSearchOpen) return;
    const trimmed = liteSearchText.trim();
    const timer = window.setTimeout(() => {
      if (trimmed) {
        actions.setSearchQuery(trimmed);
        if (state.viewMode !== "search") actions.setViewMode("search");
      } else if (state.viewMode === "search") {
        actions.setSearchQuery("");
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [actions, liteSearchOpen, liteSearchText, state.viewMode]);

  return {
    isMobileInlineSearchActive,
    liteSearchInputRef,
    liteSearchText,
    setLiteSearchText,
    closeLiteSearch,
    openMobileInlineSearch,
    searchFilters: liteSearchOpen && state.viewMode === "search" ? searchFilters : EMPTY_SEARCH_FILTERS,
    changeSearchFilters,
  };
}
