import { useCallback, useEffect, useState } from "react";
import {
  isMobileReadingViewport,
  loadMobileAutoReadMode,
  MOBILE_AUTO_READ_MODE_CHANGED_EVENT,
  MOBILE_AUTO_READ_MODE_STORAGE_KEY,
  MOBILE_READING_MEDIA_QUERY,
  saveMobileAutoReadMode,
} from "@/lib/mobileReadingMode";

export interface MobileReadingModeState {
  /** 当前设备保存的「打开笔记自动进入阅读模式」开关值（仅本设备，默认 true）。 */
  enabled: boolean;
  /** 当前是否处于移动端视口（< 768px）。 */
  isMobileViewport: boolean;
  /** 自动进入阅读模式是否实际生效：严格要求 enabled && isMobileViewport，桌面端恒为 false。 */
  active: boolean;
  /** 切换当前设备的自动阅读模式开关并广播给同页/跨标签页监听者。 */
  setEnabled: (next: boolean) => void;
}

export function useMobileReadingMode(): MobileReadingModeState {
  const [enabled, setEnabledState] = useState<boolean>(loadMobileAutoReadMode);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(isMobileReadingViewport);

  useEffect(() => {
    const syncEnabled = () => setEnabledState(loadMobileAutoReadMode());
    const syncStorage = (event: StorageEvent) => {
      if (event.key === MOBILE_AUTO_READ_MODE_STORAGE_KEY || event.key === null) {
        syncEnabled();
      }
    };

    window.addEventListener(MOBILE_AUTO_READ_MODE_CHANGED_EVENT, syncEnabled);
    window.addEventListener("storage", syncStorage);

    let cleanupMedia: (() => void) | undefined;
    if (typeof window.matchMedia === "function") {
      const media = window.matchMedia(MOBILE_READING_MEDIA_QUERY);
      const updateViewport = () => setIsMobileViewport(media.matches);
      updateViewport();
      if (typeof media.addEventListener === "function") {
        media.addEventListener("change", updateViewport);
        cleanupMedia = () => media.removeEventListener("change", updateViewport);
      } else if (typeof media.addListener === "function") {
        media.addListener(updateViewport);
        cleanupMedia = () => media.removeListener(updateViewport);
      }
    }

    return () => {
      window.removeEventListener(MOBILE_AUTO_READ_MODE_CHANGED_EVENT, syncEnabled);
      window.removeEventListener("storage", syncStorage);
      cleanupMedia?.();
    };
  }, []);

  const setEnabled = useCallback((next: boolean) => {
    setEnabledState(next);
    saveMobileAutoReadMode(next);
  }, []);

  return {
    enabled,
    isMobileViewport,
    active: enabled && isMobileViewport,
    setEnabled,
  };
}
