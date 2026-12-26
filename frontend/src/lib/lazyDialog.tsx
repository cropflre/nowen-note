import { useEffect, useRef, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { reloadApp } from "@/lib/nativeRuntimeReload";
import { toast } from "@/lib/toast";

/**
 * 只在打开时才下载的弹窗或菜单。调用方照旧按条件渲染；下载失败时提示（附带刷新页面入口）并关闭，
 * 再次打开会重新下载。不用 React.lazy：它的下载失败会一路抛到最外层错误边界，把整个界面换掉。
 */
export function lazyDialog<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): ComponentType<P & { onClose: () => void }> {
  let loaded: ComponentType<P> | null = null;

  return function LazyDialog(props: P & { onClose: () => void }) {
    const { t } = useTranslation();
    const [Dialog, setDialog] = useState<ComponentType<P> | null>(() => loaded);
    const latest = useRef({ onClose: props.onClose, message: "", reloadLabel: "" });
    latest.current = {
      onClose: props.onClose,
      message: t("extensionCenter.error.network"),
      reloadLabel: t("builtinModules.reload"),
    };

    useEffect(() => {
      if (Dialog) return;
      let closed = false;
      load().then(
        (module) => {
          loaded = module.default;
          if (!closed) setDialog(() => module.default);
        },
        (error: unknown) => {
          console.error("[lazy-dialog]", error);
          if (closed) return;
          toast.error(latest.current.message, 6000, {
            label: latest.current.reloadLabel,
            onClick: () => { void reloadApp(); },
          });
          latest.current.onClose();
        },
      );
      return () => { closed = true; };
    }, [Dialog]);

    return Dialog ? <Dialog {...props} /> : null;
  };
}
