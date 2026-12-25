import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

export type ThemeChoice = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "nowen-note-theme";
const DEFAULT_THEME: ThemeChoice = "light";
const MEDIA_QUERY = "(prefers-color-scheme: dark)";

interface ThemeContextValue {
  theme: ThemeChoice;
  resolvedTheme: ResolvedTheme;
  systemTheme: ResolvedTheme;
  setTheme: (next: ThemeChoice | ((current: ThemeChoice) => ThemeChoice)) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function isValidTheme(value: unknown): value is ThemeChoice {
  return value === "light" || value === "dark" || value === "system";
}

function readStoredTheme(): ThemeChoice {
  try {
    const stored = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    return isValidTheme(stored) ? stored : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "light";
  return window.matchMedia(MEDIA_QUERY).matches ? "dark" : "light";
}

/**
 * 切换主题期间临时禁用 CSS transition，避免 Android WebView 连续重绘大面积背景时闪白抖动；
 * 下一帧恢复，不影响普通交互动效。
 */
function temporarilyDisableTransitions(): () => void {
  if (typeof document === "undefined") return () => {};
  const style = document.createElement("style");
  style.appendChild(
    document.createTextNode(
      "*,*::before,*::after{-webkit-transition:none!important;-moz-transition:none!important;-o-transition:none!important;-ms-transition:none!important;transition:none!important}",
    ),
  );
  document.head.appendChild(style);
  return () => {
    void window.getComputedStyle(document.body);
    window.setTimeout(() => {
      style.remove();
    }, 1);
  };
}

function applyThemeClass(resolved: ResolvedTheme, suppressTransition: boolean): void {
  if (typeof document === "undefined") return;
  const cleanup = suppressTransition ? temporarilyDisableTransitions() : null;
  const root = document.documentElement;
  root.classList.remove("light", "dark");
  root.classList.add(resolved);
  root.style.colorScheme = resolved;
  cleanup?.();
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (ctx) return ctx;
  const systemTheme = getSystemTheme();
  return {
    theme: DEFAULT_THEME,
    resolvedTheme: "light",
    systemTheme,
    setTheme: () => {},
  };
}

/**
 * 原生 React 19 主题上下文（替代在客户端组件树里渲染 <script> 的 next-themes）。
 * 首屏防闪烁由 index.html 顶部的内联脚本负责，这里只负责状态同步与切换。
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const parent = useContext(ThemeContext);
  if (parent) return <>{children}</>;
  return <ThemeProviderRoot>{children}</ThemeProviderRoot>;
}

function ThemeProviderRoot({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemeChoice>(readStoredTheme);
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(getSystemTheme);
  const resolvedTheme: ResolvedTheme = theme === "system" ? systemTheme : theme;

  const setTheme = useCallback(
    (next: ThemeChoice | ((current: ThemeChoice) => ThemeChoice)) => {
      setThemeState((current) => {
        const value = typeof next === "function" ? next(current) : next;
        const normalized = isValidTheme(value) ? value : DEFAULT_THEME;
        try {
          localStorage.setItem(STORAGE_KEY, normalized);
        } catch {
          /* 隐私模式下忽略存储异常 */
        }
        return normalized;
      });
    },
    [],
  );

  // 监听系统深浅色切换
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(MEDIA_QUERY);
    const onChange = () => setSystemTheme(media.matches ? "dark" : "light");
    onChange();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    }
    media.addListener?.(onChange);
    return () => media.removeListener?.(onChange);
  }, []);

  // 监听跨标签页主题变更
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      setThemeState(isValidTheme(event.newValue) ? event.newValue : DEFAULT_THEME);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const hasMountedRef = React.useRef(false);
  useEffect(() => {
    applyThemeClass(resolvedTheme, hasMountedRef.current);
    hasMountedRef.current = true;
  }, [resolvedTheme]);

  const value = useMemo<ThemeContextValue>(
    () => ({ theme, resolvedTheme, systemTheme, setTheme }),
    [theme, resolvedTheme, systemTheme, setTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
