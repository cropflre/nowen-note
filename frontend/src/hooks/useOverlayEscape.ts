import { useEffect, useRef } from "react";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { isImeKeyEvent } from "@/lib/ime";

const openOverlays: symbol[] = [];

/**
 * 浮层打开时焦点移进来，按 Esc 或手机返回键只关最上面一层，关闭后焦点回到原处。
 * 浮层里的输入框、确认框自己处理了 Esc（阻止默认行为或冒泡）时不会连带关闭浮层。
 * 焦点必须移进来：留在正文编辑器里时，编辑器会先把 Esc 用掉。
 */
export function useOverlayEscape<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const panelRef = useRef<T>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useMobileBackClose(open, onClose);
  useEffect(() => {
    if (!open) return;
    const overlay = Symbol("overlay");
    openOverlays.push(overlay);
    const previous = document.activeElement;
    // 触屏上只收起正文的键盘，不然浮层只剩半屏，返回键也要按两次；关闭时不还原焦点，免得键盘又弹出来。
    const moveFocus = !window.matchMedia?.("(pointer: coarse)").matches;
    if (!panelRef.current?.contains(previous)) {
      if (moveFocus) panelRef.current?.focus({ preventScroll: true });
      else if (previous instanceof HTMLElement) previous.blur();
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isImeKeyEvent(event)
        || openOverlays[openOverlays.length - 1] !== overlay) return;
      event.preventDefault();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      openOverlays.splice(openOverlays.indexOf(overlay), 1);
      // 关闭时焦点已经去了别处（例如跳到了引用的笔记）就不抢回来。
      if (moveFocus && document.activeElement === document.body && previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open]);
  return panelRef;
}
