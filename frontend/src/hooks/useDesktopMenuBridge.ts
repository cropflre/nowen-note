/**
 * useDesktopMenuBridge
 * ---------------------------------------------------
 * 把 Electron 主进程菜单事件路由到 App 层动作。
 * 在非 Electron 环境（浏览器 / Capacitor）里完全 no-op。
 *
 * 设计取舍：
 *   - "新建笔记" 派发自定义 DOM event "nowen:new-note"，与快捷键、空白页的按钮共用
 *     hooks/useQuickCreateNote.ts 里的同一条逻辑。
 *   - 搜索菜单按焦点分发，Dock 搜索始终打开全局命令面板。
 *   - "键盘快捷键" 由全局 ShortcutHelpCenter 订阅 "nowen:open-shortcut-help"。
 *   - "切换侧边栏" 直接调 store actions。
 */
import { isFindShortcut, requestFocusedEditorFind } from "./useEditorFind";
import { useEffect, useRef } from "react";
import {
  isDesktop,
  onMenuAction,
  onFormatMenu,
  onFileImport,
  onLibraryContext,
  onDocAiAsk,
  type OpenFilePayload,
  type DesktopLibraryContextPayload,
  type DesktopDocAiAskPayload,
  type DesktopDocAiResult,
  type FormatMenuPayload,
} from "@/lib/desktopBridge";

export interface DesktopMenuBridgeOptions {
  onNewNote?: () => void;
  onOpenSearch?: () => void;
  onOpenSettings?: () => void;
  onToggleSidebar?: () => void;
  onFocusNoteList?: () => void;
  onFileImport?: (file: OpenFilePayload) => Promise<boolean>;
  onLibraryContext?: () => Promise<DesktopLibraryContextPayload>;
  onDocAiAsk?: (payload: DesktopDocAiAskPayload) => Promise<DesktopDocAiResult>;
  onDocAiCancel?: (requestId: string) => void;
  /** 格式菜单（macOS 格式菜单 / 快捷键）。若未提供则派发 window 事件 "nowen:format"。 */
  onFormat?: (payload: FormatMenuPayload) => void;
}

export function useDesktopMenuBridge(opts: DesktopMenuBridgeOptions) {
  const importFile = useRef(opts.onFileImport);
  importFile.current = opts.onFileImport;
  const libraryContext = useRef(opts.onLibraryContext);
  libraryContext.current = opts.onLibraryContext;
  const docAiAsk = useRef(opts.onDocAiAsk);
  docAiAsk.current = opts.onDocAiAsk;
  const docAiCancel = useRef(opts.onDocAiCancel);
  docAiCancel.current = opts.onDocAiCancel;
  useEffect(() => {
    const offs: Array<() => void> = [];
    if (importFile.current) {
      offs.push(onFileImport(file => importFile.current?.(file) ?? Promise.resolve(false)));
    }
    if (libraryContext.current) {
      offs.push(onLibraryContext(() => libraryContext.current?.() ?? Promise.resolve({ ok: false, reason: "login" })));
    }
    if (docAiAsk.current) {
      offs.push(onDocAiAsk(
        payload => docAiAsk.current?.(payload) ?? Promise.resolve({ ok: false, reason: "login" }),
        reqId => docAiCancel.current?.(reqId),
      ));
    }
    return () => {
      for (const off of offs) off();
    };
  }, []);
  useEffect(() => {
    const unsubs: Array<() => void> = [];

    unsubs.push(
      onMenuAction("menu:new-note", () => {
        if (opts.onNewNote) opts.onNewNote();
        else window.dispatchEvent(new CustomEvent("nowen:new-note"));
      })
    );
    // Dock 右键快捷入口（macOS）：复用同一 handler，保持行为统一
    unsubs.push(
      onMenuAction("dock:new-note", () => {
        if (opts.onNewNote) opts.onNewNote();
        else window.dispatchEvent(new CustomEvent("nowen:new-note"));
      })
    );
    const openGlobalSearch = () => {
      if (opts.onOpenSearch) opts.onOpenSearch();
      else window.dispatchEvent(new CustomEvent("nowen:open-command-palette"));
    };
    unsubs.push(onMenuAction("menu:search", () => {
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (!requestFocusedEditorFind()) openGlobalSearch();
    }));
    unsubs.push(onMenuAction("dock:search", openGlobalSearch));
    if (isDesktop()) {
      const onKeyDown = (event: KeyboardEvent) => {
        if (!isFindShortcut(event) || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        event.preventDefault();
        openGlobalSearch();
      };
      window.addEventListener("keydown", onKeyDown);
      unsubs.push(() => window.removeEventListener("keydown", onKeyDown));
    }
    unsubs.push(
      onMenuAction("menu:open-settings", () => {
        if (opts.onOpenSettings) opts.onOpenSettings();
        else window.dispatchEvent(new CustomEvent("nowen:open-settings"));
      })
    );
    unsubs.push(
      onMenuAction("menu:open-shortcuts", () => {
        window.dispatchEvent(new CustomEvent("nowen:open-shortcut-help"));
      })
    );
    unsubs.push(
      onMenuAction("menu:toggle-sidebar", () => {
        if (opts.onToggleSidebar) opts.onToggleSidebar();
        else window.dispatchEvent(new CustomEvent("nowen:toggle-sidebar"));
      })
    );
    unsubs.push(
      onMenuAction("menu:focus-note-list", () => {
        if (opts.onFocusNoteList) opts.onFocusNoteList();
        else window.dispatchEvent(new CustomEvent("nowen:focus-note-list"));
      })
    );
    // 格式菜单（加粗/斜体/标题等）：payload 由 Electron 菜单 click 时发出
    unsubs.push(
      onFormatMenu((payload) => {
        if (opts.onFormat) opts.onFormat(payload);
        else
          window.dispatchEvent(
            new CustomEvent<FormatMenuPayload>("nowen:format", { detail: payload })
          );
      })
    );

    return () => {
      for (const u of unsubs) u();
    };
    // 依赖 opts 的各回调，按引用变化重新订阅
  }, [
    opts.onNewNote,
    opts.onOpenSearch,
    opts.onOpenSettings,
    opts.onToggleSidebar,
    opts.onFocusNoteList,
    opts.onFormat,
  ]);
}
