﻿import { useEffect, useRef } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";
import { SplashScreen } from "@capacitor/splash-screen";
import { StatusBar, Style } from "@capacitor/status-bar";
import { Keyboard } from "@capacitor/keyboard";
import { Haptics, ImpactStyle, NotificationType } from "@capacitor/haptics";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";

const ENABLE_NATIVE_HAPTICS = false;

/** 判断是否运行在原生平台（Android / iOS） */
export function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
}

function shouldUseNativeHaptics(): boolean {
  return ENABLE_NATIVE_HAPTICS && isNativePlatform();
}
/** 检测是否在鸿蒙 ArkWeb WebView 环境中 */
function isHarmonyWebView(): boolean {
  if (typeof navigator === "undefined") return false;
  return navigator.userAgent.includes("HarmonyOS") || !!(window as any).__HARMONY__;
}

/** 判断是否在鸿蒙 ArkWeb WebView 环境中 */
export function isHarmonyOS(): boolean {
  return isHarmonyWebView();
}

// ---------------------------------------------------------------------------
// 模块加载时立刻把 `data-native` 标记写到 <html>，让 CSS 里 html[data-native="..."]
// 的安全区兜底（见 index.css）从 **首次渲染** 起就生效。如果等到 useStatusBarSync
// 的 useEffect 才设置，登录页 / SplashGate 等先渲染的组件会拿不到 --safe-area-top
// 的兜底值，导致顶栏贴住状态栏。
// ---------------------------------------------------------------------------
if (typeof document !== "undefined") {
  try {
    const platform = Capacitor.getPlatform(); // "android" | "ios" | "web"
    if (platform === "android" || platform === "ios") {
      document.documentElement.setAttribute("data-native", platform);
    }
    // HarmonyOS ArkWeb WebView
    if (isHarmonyWebView()) {
      document.documentElement.setAttribute("data-native", "harmony");
    }
  } catch {
    /* 非浏览器环境忽略 */
  }
}

/**
 * P0: Android 返回键处理
 * 唯一的原生 backButton 监听，按层级依次关闭：浮层 → 侧边栏 → 编辑器 → 确认退出。
 */
export function useBackButton({
  mobileView,
  mobileSidebarOpen,
  onBackToList,
  onCloseSidebar,
  onBackToNotes,
}: {
  mobileView: "list" | "editor";
  mobileSidebarOpen: boolean;
  onBackToList: () => void;
  onCloseSidebar: () => void;
  /** 精简模式下在非笔记扩展模块时退回笔记列表；返回 true 表示已消费本次返回键。 */
  onBackToNotes?: () => boolean;
}) {
  // 用于双击返回退出的时间戳
  const lastBackPress = useRef(0);
  const stateRef = useRef({ mobileView, mobileSidebarOpen, onBackToList, onCloseSidebar, onBackToNotes });
  stateRef.current = { mobileView, mobileSidebarOpen, onBackToList, onCloseSidebar, onBackToNotes };

  useEffect(() => {
    if (!isNativePlatform()) return;

    const handler = CapApp.addListener("backButton", () => {
      // 层级 1-2：全屏 Viewer、Modal / Sheet 等浮层只消费自身一层。
      if (consumeMobileBack()) return;

      const current = stateRef.current;

      // 层级 3：侧边栏打开 → 关闭侧边栏
      if (current.mobileSidebarOpen) {
        current.onCloseSidebar();
        return;
      }

      // 层级 4：编辑器视图 → 返回笔记列表
      if (current.mobileView === "editor") {
        current.onBackToList();
        return;
      }

      // 层级 4.5：精简模式下停留在扩展模块（任务/导图/回收站等）→ 回到笔记列表
      if (current.onBackToNotes?.()) {
        return;
      }

      // 层级 5：已经在列表视图 → 双击退出 App
      const now = Date.now();
      if (now - lastBackPress.current < 2000) {
        CapApp.exitApp();
      } else {
        lastBackPress.current = now;
        // 触觉反馈提示用户再按一次退出
        haptic.warning();
      }
    });

    return () => {
      handler.then((h) => h.remove());
    };
  }, []);
}

/**
 * P1: Splash Screen 控制
 * 在应用完成初始化渲染后手动隐藏启动屏
 */
export function hideSplashScreen() {
  if (!isNativePlatform()) return;
  SplashScreen.hide({ fadeOutDuration: 300 });
  syncSystemBars();
  // 启动图撤下时，系统会把状态栏和导航栏的图标改回启动前的颜色，撤完再设一次。
  setTimeout(syncSystemBars, 400);
}

interface SystemBarThemePlugin { apply(options: { color: string; dark: boolean }): Promise<void> }
let systemBarTheme: SystemBarThemePlugin | undefined;

/** 状态栏和安卓的导航栏跟着应用主题走。 */
function syncSystemBars() {
  const isDark = document.documentElement.classList.contains("dark");
  const color = isDark ? "#0d1117" : "#ffffff";
  StatusBar.setStyle({ style: isDark ? Style.Dark : Style.Light }).catch(() => {});
  StatusBar.setBackgroundColor({ color }).catch(() => {});
  if (Capacitor.getPlatform() !== "android") return;
  // 安卓 15 起上面的底色不起作用，露出的是跟随手机而不是跟随应用的窗口底色，由应用自己的插件补上。
  systemBarTheme ??= registerPlugin<SystemBarThemePlugin>("SystemBarTheme");
  systemBarTheme.apply({ color, dark: isDark }).catch(() => {});
}

/**
 * P2: 状态栏与主题同步
 * 监听 HTML class 变化，自动切换状态栏样式
 * 确保状态栏不覆盖 WebView 内容
 */
export function useStatusBarSync() {
  useEffect(() => {
    if (!isNativePlatform()) return;

    // 标注当前原生平台：CSS 里根据 html[data-native="android"] 切换 --safe-area-top
    // 策略（详见 index.css），避免 Android overlay:false 下 env() 恒为 0 的坑
    const platform = Capacitor.getPlatform(); // "android" | "ios" | "web"
    document.documentElement.setAttribute("data-native", platform);

    // 确保状态栏不覆盖 WebView 内容（状态栏占据独立空间，不盖住返回按钮）
    // 延迟执行确保原生层已就绪
    const ensureNoOverlay = () => {
      StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
    };
    ensureNoOverlay();
    // 延迟再执行一次，防止初始化时序问题
    const timer = setTimeout(ensureNoOverlay, 500);

    // Android overlay:false 下 env(safe-area-inset-top) 永远是 0；
    // 但 Android 15+ (targetSdk>=35) 强制 Edge-to-Edge，setOverlaysWebView(false)
    // 在新系统上事实上不再生效——状态栏会持续 overlay 在 WebView 上。无论哪种
    // 情况，顶部都需要避让一段距离。
    //
    // 测量策略（按可信度从高到低尝试）：
    //   1) env(safe-area-inset-top)：浏览器规范的安全区，Capacitor 6+ Android 14+
    //      Edge-to-Edge 下能正确返回真实状态栏（含刘海避让）。最可信，优先使用。
    //   2) 兜底常量 28px：覆盖普通屏真实状态栏（Android 24dp ≈ 24-30px CSS）。
    //      故意不再用 `screen.height - visualViewport.height` 做差值估算——
    //      该差值在 Edge-to-Edge 下混合了状态栏 + 系统导航条 + 输入法等多种
    //      占用，硬分给顶部会导致顶部留白远大于真实状态栏（实测 70~80px），
    //      视觉上极不雅观。刘海屏由 (1) env() 提供真值即可，无需"猜"。
    //   - 只在 Android 上注入，iOS 走 env()
    let applyStatusBarHeight: (() => void) | null = null;
    if (platform === "android") {
      applyStatusBarHeight = () => {
        // 1) 先尝试读 env(safe-area-inset-top) —— 临时塞进一个隐藏元素再 getComputedStyle
        let topInset = 0;
        try {
          const probe = document.createElement("div");
          probe.style.cssText =
            "position:fixed;top:0;left:0;width:0;height:env(safe-area-inset-top,0px);visibility:hidden;pointer-events:none;";
          document.body.appendChild(probe);
          const rect = probe.getBoundingClientRect();
          topInset = rect.height;
          document.body.removeChild(probe);
        } catch {
          /* ignore */
        }

        // 2) 兜底：env() 失效时使用 28px 常量。不再做差值估算，避免误差。
        //    刘海/挖孔屏 env() 通常正常返回 36-50px+，由 (1) 自动覆盖。
        const finalTop = topInset > 0 ? topInset : 28;

        document.documentElement.style.setProperty(
          "--android-status-bar-height",
          `${finalTop}px`,
        );
        // Android 15+ Edge-to-Edge 下底部导航/手势栏也是 overlay。
        // 兜底 24px（手势条 16dp + 少量呼吸），与 CSS 兜底保持一致。
        document.documentElement.style.setProperty(
          "--android-nav-bar-height",
          `24px`,
        );
      };
      applyStatusBarHeight();
      // 旋转屏或 splitscreen 变化后重新测量
      window.visualViewport?.addEventListener("resize", applyStatusBarHeight);
      window.addEventListener("orientationchange", applyStatusBarHeight);
    }

    // 初始化时立即执行一次
    syncSystemBars();

    // 监听 <html> 的 class 变化（next-themes 通过修改 class 切换主题）
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === "attributes" && mutation.attributeName === "class") {
          syncSystemBars();
        }
      }
    });

    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => {
      clearTimeout(timer);
      observer.disconnect();
      if (applyStatusBarHeight) {
        window.visualViewport?.removeEventListener("resize", applyStatusBarHeight);
        window.removeEventListener("orientationchange", applyStatusBarHeight);
      }
    };
  }, []);
}

/**
 * P5: 键盘弹出布局适配
 * 监听软键盘显示/隐藏事件，动态调整可视区域高度
 * 确保编辑器光标始终可见，不被键盘遮挡
 */
export function useKeyboardLayout() {
  useEffect(() => {
    if (!isNativePlatform()) return;

    const html = document.documentElement;
    let width = window.innerWidth;
    let heightBeforeFocus = window.innerHeight;
    let keyboardHeight = 0;
    let open = false;
    let turned = false;
    let frame = 0;
    let scroll: HTMLElement | null = null;

    // 只滚动正文容器。对整个 contenteditable 调用 scrollIntoView 会把长文首尾
    // 当作定位目标，还可能带动页面和固定工具栏一起移动。
    const revealCaret = () => {
      const active = document.activeElement;
      if (!scroll || !active?.matches(".ProseMirror, .cm-content") || !scroll.contains(active)) return;
      const selection = window.getSelection();
      if (!selection?.isCollapsed || !selection.rangeCount || !active.contains(selection.anchorNode)) return;
      const caret = selection.getRangeAt(0).getBoundingClientRect();
      if (!caret.height) return;
      const bounds = scroll.getBoundingClientRect();
      const gap = 12;
      if (caret.bottom > bounds.bottom - gap) scroll.scrollTop += caret.bottom - bounds.bottom + gap;
      else if (caret.top < bounds.top + gap) scroll.scrollTop -= bounds.top + gap - caret.top;
    };

    const scheduleCaret = () => {
      if (!open || !scroll) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(revealCaret);
    };
    // 展开格式栏会缩小正文，但不会触发窗口 resize。仅在键盘打开时观察当前编辑区。
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleCaret);
    const trackEditor = () => {
      const active = document.activeElement;
      observer?.disconnect();
      scroll = active?.matches(".ProseMirror, .cm-content")
        ? active.closest<HTMLElement>("[data-windowed-tiptap-editor]")
          ?? active.closest<HTMLElement>('[data-note-reading-scroll="richtext"], .cm-scroller')
        : null;
      if (scroll) observer?.observe(scroll);
    };

    const update = () => {
      if (width !== window.innerWidth) {
        width = window.innerWidth;
        heightBeforeFocus = window.innerHeight;
        turned = true;
      }
      heightBeforeFocus = Math.max(heightBeforeFocus, window.innerHeight);
      if (!open) return;
      if (turned) {
        // 键盘开着时转屏，安卓只缩小窗口，不再通知新的键盘高度。
        keyboardHeight = heightBeforeFocus - window.innerHeight;
        html.style.setProperty("--keyboard-height", `${keyboardHeight}px`);
      }
      // 系统可能在原生键盘通知之前或之后缩小 WebView。仅为仍被遮挡的部分留出空间。
      const inset = Math.max(0, keyboardHeight - (heightBeforeFocus - window.innerHeight));
      html.style.setProperty("--editor-keyboard-inset", `${inset}px`);
      scheduleCaret();
    };
    const onFocus = () => {
      if (!open) heightBeforeFocus = window.innerHeight;
      else {
        trackEditor();
        scheduleCaret();
      }
    };
    document.addEventListener("focusin", onFocus);
    window.addEventListener("resize", update);

    const showHandler = Keyboard.addListener("keyboardWillShow", (info) => {
      keyboardHeight = info.keyboardHeight;
      open = true;
      turned = false;
      html.style.setProperty("--keyboard-height", `${keyboardHeight}px`);
      html.dataset.keyboard = "open";
      trackEditor();
      update();
      const active = document.activeElement;
      if (active && !scroll) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          if (active === document.activeElement) active.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
        });
      }
    });

    const hideHandler = Keyboard.addListener("keyboardWillHide", () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      scroll = null;
      keyboardHeight = 0;
      open = false;
      html.style.setProperty("--keyboard-height", "0px");
      html.style.setProperty("--editor-keyboard-inset", "0px");
      delete html.dataset.keyboard;
    });

    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      document.removeEventListener("focusin", onFocus);
      window.removeEventListener("resize", update);
      showHandler.then((h) => h.remove());
      hideHandler.then((h) => h.remove());
    };
  }, []);
}

/**
 * P7: 触觉反馈工具函数
 * 默认禁用原生震动，保留统一 API 形状供调用方复用
 */
export const haptic = {
  /** 轻触反馈 - 用于普通点击操作（切换收藏、置顶等） */
  light: () => {
    if (!shouldUseNativeHaptics()) return;
    Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
  },

  /** 中等反馈 - 用于重要操作（删除、移动笔记等） */
  medium: () => {
    if (!shouldUseNativeHaptics()) return;
    Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {});
  },

  /** 重度反馈 - 用于危险操作确认（永久删除等） */
  heavy: () => {
    if (!shouldUseNativeHaptics()) return;
    Haptics.impact({ style: ImpactStyle.Heavy }).catch(() => {});
  },

  /** 成功通知 - 用于操作成功（保存完成、同步成功等） */
  success: () => {
    if (!shouldUseNativeHaptics()) return;
    Haptics.notification({ type: NotificationType.Success }).catch(() => {});
  },

  /** 警告通知 - 用于提醒操作（双击返回退出提示等） */
  warning: () => {
    if (!shouldUseNativeHaptics()) return;
    Haptics.notification({ type: NotificationType.Warning }).catch(() => {});
  },

  /** 错误通知 - 用于操作失败（保存失败、网络错误等） */
  error: () => {
    if (!shouldUseNativeHaptics()) return;
    Haptics.notification({ type: NotificationType.Error }).catch(() => {});
  },

  /** 选择反馈 - 用于列表项选中、切换开关等 */
  selection: () => {
    if (!shouldUseNativeHaptics()) return;
    Haptics.selectionStart().catch(() => {});
    Haptics.selectionEnd().catch(() => {});
  },
};
