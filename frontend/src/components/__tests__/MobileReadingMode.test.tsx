import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadMobileAutoReadMode,
  MOBILE_AUTO_READ_MODE_STORAGE_KEY,
  saveMobileAutoReadMode,
} from "@/lib/mobileReadingMode";
import { useMobileReadingMode, type MobileReadingModeState } from "@/hooks/useMobileReadingMode";
import {
  markNewNoteForImmediateEdit,
  resolveNoteOpenReadOnlyModes,
} from "@/lib/newNoteImmediateEdit";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function installMatchMedia(matches: boolean) {
  const listeners = new Set<() => void>();
  let current = matches;
  const mediaQueryList = {
    get matches() {
      return current;
    },
    media: "(max-width: 767px)",
    onchange: null,
    addEventListener: (_event: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_event: string, listener: () => void) => listeners.delete(listener),
    addListener: (listener: () => void) => listeners.add(listener),
    removeListener: (listener: () => void) => listeners.delete(listener),
    dispatchEvent: () => true,
  };
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn(() => mediaQueryList),
  });
  return {
    setMatches(next: boolean) {
      current = next;
      listeners.forEach((listener) => listener());
    },
  };
}

describe("Mobile auto reading mode (Issue #727)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("defaults to enabled on mobile devices and persists explicit device toggles", () => {
    expect(localStorage.getItem(MOBILE_AUTO_READ_MODE_STORAGE_KEY)).toBeNull();
    expect(loadMobileAutoReadMode()).toBe(true);

    saveMobileAutoReadMode(false);
    expect(localStorage.getItem(MOBILE_AUTO_READ_MODE_STORAGE_KEY)).toBe("false");
    expect(loadMobileAutoReadMode()).toBe(false);

    saveMobileAutoReadMode(true);
    expect(loadMobileAutoReadMode()).toBe(true);
  });

  it("activates only on mobile viewports and reacts to viewport/toggle updates", () => {
    const media = installMatchMedia(true);
    const captured: { current: MobileReadingModeState | null } = { current: null };

    function Probe() {
      captured.current = useMobileReadingMode();
      return null;
    }

    act(() => root.render(<Probe />));
    expect(captured.current?.enabled).toBe(true);
    expect(captured.current?.isMobileViewport).toBe(true);
    expect(captured.current?.active).toBe(true);

    act(() => media.setMatches(false));
    expect(captured.current?.enabled).toBe(true);
    expect(captured.current?.isMobileViewport).toBe(false);
    expect(captured.current?.active).toBe(false);

    act(() => media.setMatches(true));
    expect(captured.current?.active).toBe(true);

    act(() => captured.current?.setEnabled(false));
    expect(captured.current?.enabled).toBe(false);
    expect(captured.current?.active).toBe(false);
  });

  it("enters reading mode for existing notes on mobile while keeping newly created notes editable", () => {
    expect(
      resolveNoteOpenReadOnlyModes("existing-note", { lockOnOpen: false, mobileAutoRead: true }),
    ).toEqual({ viewLocked: false, mobileReading: true });

    markNewNoteForImmediateEdit("fresh-note");
    expect(
      resolveNoteOpenReadOnlyModes("fresh-note", { lockOnOpen: false, mobileAutoRead: true }),
    ).toEqual({ viewLocked: false, mobileReading: false });

    // 再次打开同一篇新建笔记时，不再跳过阅读模式。
    expect(
      resolveNoteOpenReadOnlyModes("fresh-note", { lockOnOpen: false, mobileAutoRead: true }),
    ).toEqual({ viewLocked: false, mobileReading: true });

    // 账号偏好 lockOnOpen 开启时走会话锁，避免解锁后二次退出阅读态。
    expect(
      resolveNoteOpenReadOnlyModes("locked-by-pref", { lockOnOpen: true, mobileAutoRead: true }),
    ).toEqual({ viewLocked: true, mobileReading: false });

    // 桌面端（mobileAutoRead: false）默认直接可编辑。
    expect(
      resolveNoteOpenReadOnlyModes("desktop-note", { lockOnOpen: false, mobileAutoRead: false }),
    ).toEqual({ viewLocked: false, mobileReading: false });
  });

  it("hides rich-text toolbar on mobile read-only and places titles inside scrollable containers", () => {
    const tiptapSource = readFileSync(path.resolve(__dirname, "../TiptapEditor.tsx"), "utf8");
    const markdownSource = readFileSync(path.resolve(__dirname, "../MarkdownEditorImpl.tsx"), "utf8");
    const editorPaneSource = readFileSync(path.resolve(__dirname, "../EditorPane.tsx"), "utf8");

    // 富文本移动端只读时隐藏工具栏
    expect(tiptapSource).toContain("{!presentationMode && (editable || !isMobile) && (");

    // 富文本标题位于正文滚动容器内部（标题非固定）
    const tiptapScrollStart = tiptapSource.indexOf('data-note-reading-scroll="richtext"');
    const tiptapTitlePos = tiptapSource.indexOf('data-mobile-editor-title=""');
    expect(tiptapScrollStart).toBeGreaterThan(-1);
    expect(tiptapTitlePos).toBeGreaterThan(tiptapScrollStart);

    // Markdown 移动端只读时自动呈现预览视图并隐藏底部状态栏
    expect(markdownSource).toContain('const effectiveViewMode: MarkdownViewMode = !editable && isMobile ? "preview" : viewMode;');
    expect(markdownSource).toContain('data-markdown-scroll-container={effectiveViewMode !== "split" ? "true" : undefined}');
    expect(markdownSource).toContain('{effectiveViewMode !== "split" && titleBlock}');
    expect(markdownSource).toContain('className={effectiveViewMode === "split" ? "h-full" : "overflow-visible"}');

    // EditorPane 提供移动端一键切换编辑/完成入口并支持按滚动容器吸顶标题
    expect(editorPaneSource).toContain("data-mobile-reading-toggle=");
    expect(editorPaneSource).toContain("data-mobile-reading-mode=");
    expect(editorPaneSource).toContain('[data-markdown-scroll-container="true"]');
  });
});
