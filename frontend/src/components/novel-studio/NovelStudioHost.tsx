import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getAccessToken } from "@/lib/authSession";
import { lazyDialog } from "@/lib/lazyDialog";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { NOVEL_STUDIO_PLUGIN_ID, PLUGIN_CONTRIBUTIONS_CHANGED_EVENT, pluginApi } from "@/lib/pluginApi";
import type { NovelStudioPanelProps } from "./NovelStudioPanel";

import { ensureTranslationModule } from "@/i18n";
const NovelStudioPanel = lazyDialog(async () => { await ensureTranslationModule("novel"); return import("./NovelStudioPanel"); });

type Chapter = Pick<NovelStudioPanelProps, "note" | "editor" | "canWrite">;

interface NovelStudioHostValue {
  /** 网文工坊插件是否已安装并启用 */
  available: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  container: HTMLElement;
  setAttached: (attached: boolean) => void;
  setChapter: (chapter: Chapter) => void;
}

const HostContext = createContext<NovelStudioHostValue | null>(null);

/** 打开或关闭网文工坊；外层没有 NovelStudioHost 时返回 null */
export const useNovelStudioHost = () => useContext(HostContext);

/**
 * 切换笔记时整个编辑器都会重建。面板因此挂在外层，只把自己的 DOM 放进编辑器里的插槽：
 * 换章节时不会关闭，填到一半的设定和进行中的生成也都还在。
 *
 * 网文工坊作为可安装/卸载的官方插件（nowenlab.novel-studio）存在：
 * 只有该插件已安装且处于 enabled 状态时，才开放入口并懒加载面板；卸载或禁用后立即收起并隐藏。
 */
export function NovelStudioHost({
  children,
  forceEnabled = false,
}: {
  children: React.ReactNode;
  /** 仅用于单元测试直接验证面板宿主行为，生产环境始终由插件启用状态驱动 */
  forceEnabled?: boolean;
}) {
  const [container] = useState(() => {
    const element = document.createElement("div");
    element.style.display = "contents";
    return element;
  });
  const [available, setAvailable] = useState(forceEnabled);
  const [open, setOpen] = useState(false);
  const [attached, setAttached] = useState(false);
  const [chapter, setChapter] = useState<Chapter | null>(null);
  // 第一次打开才加载，之后一直保留；禁用或卸载插件后重置
  const started = useRef(false);

  const refreshAvailability = useCallback(async () => {
    if (forceEnabled) {
      setAvailable(true);
      return;
    }
    if (isMobileLocalMode() || !getAccessToken()) {
      setAvailable(false);
      setOpen(false);
      started.current = false;
      return;
    }
    try {
      const plugins = await pluginApi.list();
      const enabled = plugins.some((item) => item.id === NOVEL_STUDIO_PLUGIN_ID && item.status === "enabled");
      setAvailable(enabled);
      if (!enabled) {
        setOpen(false);
        started.current = false;
      }
    } catch {
      setAvailable(false);
      setOpen(false);
      started.current = false;
    }
  }, [forceEnabled]);

  useEffect(() => {
    void refreshAvailability();
    if (forceEnabled || typeof window === "undefined") return;
    const onChange = () => { void refreshAvailability(); };
    window.addEventListener(PLUGIN_CONTRIBUTIONS_CHANGED_EVENT, onChange);
    window.addEventListener("nowen:token-changed", onChange);
    return () => {
      window.removeEventListener(PLUGIN_CONTRIBUTIONS_CHANGED_EVENT, onChange);
      window.removeEventListener("nowen:token-changed", onChange);
    };
  }, [forceEnabled, refreshAvailability]);

  const setOpenGuarded = useCallback((next: boolean) => {
    setOpen(available ? next : false);
  }, [available]);

  started.current = available && (started.current || open);

  const host = useMemo(
    () => ({ available, open: available && open, setOpen: setOpenGuarded, container, setAttached, setChapter }),
    [available, container, open, setOpenGuarded],
  );
  return (
    <HostContext.Provider value={host}>
      {children}
      {available && started.current && chapter && createPortal(
        // onClose 只在面板下载不了时用到：整个撤下，下次打开再重新下载。
        <NovelStudioPanel {...chapter} open={open && attached} onOpenChange={setOpenGuarded} onClose={() => { started.current = false; setOpen(false); }} />,
        container,
      )}
    </HostContext.Provider>
  );
}

/** 面板在编辑器里的位置；不支持的笔记类型不渲染它，面板就跟着隐藏 */
export function NovelStudioSlot({ note, editor, canWrite }: Chapter) {
  const slot = useRef<HTMLDivElement>(null);
  const { container, setAttached, setChapter } = useNovelStudioHost() || {};
  useLayoutEffect(() => {
    if (!container || !setAttached) return;
    slot.current?.appendChild(container);
    setAttached(true);
    return () => {
      container.remove();
      setAttached(false);
    };
  }, [container, setAttached]);
  useLayoutEffect(() => {
    setChapter?.({ note, editor, canWrite });
  }, [canWrite, editor, note, setChapter]);
  return <div ref={slot} className="contents" />;
}
