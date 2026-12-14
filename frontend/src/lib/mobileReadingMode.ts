export const MOBILE_AUTO_READ_MODE_STORAGE_KEY = "nowen.mobileAutoReadMode.enabled.v1";
export const MOBILE_AUTO_READ_MODE_CHANGED_EVENT = "nowen:mobile-auto-read-mode-changed";
export const MOBILE_READING_MEDIA_QUERY = "(max-width: 767px)";

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * 移动端查看笔记时默认自动进入阅读模式（隐藏编辑器工具栏，防止浏览时误触弹出键盘）。
 * 仅保存在当前设备 localStorage，默认开启；用户可在移动端偏好设置中随时关闭。
 */
export function loadMobileAutoReadMode(): boolean {
  try {
    return storage()?.getItem(MOBILE_AUTO_READ_MODE_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function saveMobileAutoReadMode(enabled: boolean): void {
  try {
    storage()?.setItem(MOBILE_AUTO_READ_MODE_STORAGE_KEY, String(enabled));
  } catch {
    // 存储不可用时，当前会话内 React 状态仍可立即切换。
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(MOBILE_AUTO_READ_MODE_CHANGED_EVENT, { detail: { enabled } }));
  }
}

export function isMobileReadingViewport(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (typeof window.matchMedia === "function") {
      return window.matchMedia(MOBILE_READING_MEDIA_QUERY).matches;
    }
  } catch {
    // 回退至 innerWidth 判断
  }
  return Number.isFinite(window.innerWidth) && window.innerWidth < 768;
}
