import { useEffect, useRef, useState, type RefObject } from "react";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";

/**
 * Escape 和手机返回键只关最上面这一层浮层。
 * 在 window 的捕获阶段拦下 Escape，不连带取消节点选择，也不会关掉外面的编辑弹窗。
 */
export function useDismissLayer(onDismiss: () => void, enabled = true): void {
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // 输入法用 Escape 取消候选词时不关浮层。
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      dismissRef.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    const unregister = registerMobileBackHandler("sheet", () => { dismissRef.current(); });
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      unregister();
    };
  }, [enabled]);
}

/**
 * 浮层打开时把焦点移进来，删除键、方向键才不会误伤画布上选中的节点；关掉后还给原来的元素。
 * 不传 layer 时只负责还焦点。
 */
export function useLayerFocus(layer?: RefObject<HTMLElement | null>): void {
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    const element = layer?.current;
    if (element && !element.contains(document.activeElement)) element.focus({ preventScroll: true });
    return () => {
      if (!document.activeElement || document.activeElement === document.body) opener?.focus({ preventScroll: true });
    };
  }, [layer, opener]);
}
