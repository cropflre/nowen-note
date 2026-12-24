import { useEffect, useRef, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";

interface OnDemandCenterProps {
  /** 打开窗口的事件，窗口组件必须是它唯一的处理者。 */
  openEvent: string;
  load: () => Promise<{ default: ComponentType }>;
  /** 下载失败时通知正在等待结果的调用方。 */
  onLoadFailed?: (details: unknown[]) => void;
}

/**
 * 低频窗口只在第一次打开时下载。下载期间的打开请求先记下，窗口挂载并开始监听后再补发给它；
 * 下载失败时提示用户，再点一次会重新下载。
 */
export default function OnDemandCenter({ openEvent, load, onLoadFailed }: OnDemandCenterProps) {
  const { t } = useTranslation();
  const [Center, setCenter] = useState<ComponentType | null>(null);
  const waiting = useRef<unknown[]>([]);
  const failed = useRef({ onLoadFailed, message: "" });
  failed.current = { onLoadFailed, message: t("extensionCenter.error.network") };

  useEffect(() => {
    if (Center) {
      // 子组件的 effect 先执行，此时窗口已经在监听了。
      for (const detail of waiting.current.splice(0)) window.dispatchEvent(new CustomEvent(openEvent, { detail }));
      return;
    }
    let disposed = false;
    const open = (event: Event) => {
      waiting.current.push((event as CustomEvent<unknown>).detail);
      if (waiting.current.length > 1) return;
      load().then(
        (module) => { if (!disposed) setCenter(() => module.default); },
        (error: unknown) => {
          console.error(`[on-demand] ${openEvent}`, error);
          const details = waiting.current.splice(0);
          failed.current.onLoadFailed?.(details);
          if (!disposed) toast.error(failed.current.message);
        },
      );
    };
    window.addEventListener(openEvent, open);
    return () => {
      disposed = true;
      window.removeEventListener(openEvent, open);
    };
  }, [Center, load, openEvent]);

  return Center ? <Center /> : null;
}
