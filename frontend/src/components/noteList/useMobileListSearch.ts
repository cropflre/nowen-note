import React, { useEffect, useCallback, useState, useRef } from "react";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";
import {
  MOBILE_LITE_CLOSE_SEARCH_EVENT,
  MOBILE_LITE_OPEN_SEARCH_EVENT,
  MOBILE_LITE_SCROLL_LIST_TOP_EVENT,
  MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT,
} from "@/lib/mobileLiteMode";
import type { ListState, ListActions } from "./types";

interface MobileListSearchOptions {
  mobileLiteActive: boolean;
  state: ListState;
  actions: ListActions;
  scrollAreaRef: React.RefObject<HTMLDivElement | null>;
}

export function useMobileListSearch({ mobileLiteActive, state, actions, scrollAreaRef }: MobileListSearchOptions) {
  const [liteSearchOpen, setLiteSearchOpen] = useState(false);
  const [liteSearchText, setLiteSearchText] = useState("");
  const liteSearchInputRef = useRef<HTMLInputElement | null>(null);
  const previousViewBeforeLiteSearchRef = useRef<"all" | "notebook" | "favorites" | "tag">("all");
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
      window.dispatchEvent(new CustomEvent(MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT, { detail: { focused: false } }));
    };
    const onScrollTop = () => {
      const viewport = scrollAreaRef.current?.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]");
      viewport?.scrollTo({ top: 0, behavior: "smooth" });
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
  };
}
