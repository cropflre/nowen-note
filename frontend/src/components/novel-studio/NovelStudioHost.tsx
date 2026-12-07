import React, { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { NovelStudioPanelProps } from "./NovelStudioPanel";

const NovelStudioPanel = React.lazy(() => import("./NovelStudioPanel"));

type Chapter = Pick<NovelStudioPanelProps, "note" | "editor" | "runWrite" | "canWrite">;

interface NovelStudioHostValue {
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
 */
export function NovelStudioHost({ children }: { children: React.ReactNode }) {
  const [container] = useState(() => {
    const element = document.createElement("div");
    element.style.display = "contents";
    return element;
  });
  const [open, setOpen] = useState(false);
  const [attached, setAttached] = useState(false);
  const [chapter, setChapter] = useState<Chapter | null>(null);
  // 第一次打开才加载，之后一直保留
  const started = useRef(false);
  started.current = started.current || open;

  const host = useMemo(() => ({ open, setOpen, container, setAttached, setChapter }), [container, open]);
  return (
    <HostContext.Provider value={host}>
      {children}
      {started.current && chapter && createPortal(
        <React.Suspense fallback={null}>
          <NovelStudioPanel {...chapter} open={open && attached} onOpenChange={setOpen} />
        </React.Suspense>,
        container,
      )}
    </HostContext.Provider>
  );
}

/** 面板在编辑器里的位置；不支持的笔记类型不渲染它，面板就跟着隐藏 */
export function NovelStudioSlot({ note, editor, runWrite, canWrite }: Chapter) {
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
    setChapter?.({ note, editor, runWrite, canWrite });
  }, [canWrite, editor, note, runWrite, setChapter]);
  return <div ref={slot} className="contents" />;
}
