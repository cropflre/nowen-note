import { useEffect, useRef } from "react";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";

/**
 * 浮层打开期间，手机返回键先交给它处理，不会穿透到列表或退出应用。
 * 只在开关时登记：重新渲染时再登记会打乱浮层的先后顺序，先关掉下面那一层。
 * 正在保存等不能关闭的时候，由 onBack 自己忽略。
 */
export function useMobileBackClose(open: boolean, onBack: () => void): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  useEffect(() => {
    if (!open) return;
    return registerMobileBackHandler("modal", () => { onBackRef.current(); });
  }, [open]);
}

/** 直接写在页面里的条件弹窗用这个：放进弹窗的 JSX，挂载期间返回键归它。 */
export function MobileBackClose({ onBack }: { onBack: () => void }): null {
  useMobileBackClose(true, onBack);
  return null;
}
