import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ChevronRight, CloudOff, RefreshCw } from "lucide-react";
import { openSyncSettings } from "@/lib/desktopSyncEvents";
import { isAndroidNativeRuntime, requestMobileAccountLogin } from "@/lib/mobileLocalMode";
import { reloadApp } from "@/lib/nativeRuntimeReload";
import { useMobileSyncStatus } from "@/lib/useMobileSyncStatus";
import { cn } from "@/lib/utils";
import { findNoteListViewport } from "./listPosition";

const SYNCING_DELAY_MS = 2_000;

/** 手机列表标题栏下的同步状态。一切正常时不占地方，短暂的同步不闪。 */
export function MobileSyncStatusRow() {
  const { t } = useTranslation();
  const { state } = useMobileSyncStatus(isAndroidNativeRuntime());
  const kind = state?.kind;
  const [slow, setSlow] = useState(false);
  const [announced, setAnnounced] = useState("");
  const rowRef = useRef<HTMLButtonElement>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const heightRef = useRef<number | null>(null);

  useEffect(() => {
    setSlow(false);
    if (kind !== "syncing") return;
    const timer = setTimeout(() => setSlow(true), SYNCING_DELAY_MS);
    return () => clearTimeout(timer);
  }, [kind]);

  const visible = !!state && kind !== "synced" && kind !== "localOnly" && (kind !== "syncing" || slow);
  const text = state && visible ? t(`mobileSyncState.${state.text}`, state.values) : "";

  // 读屏只在状态换了一种时读一次，数字变化不反复播报。
  const textRef = useRef(text);
  textRef.current = text;
  useEffect(() => { setAnnounced(visible ? textRef.current : ""); }, [kind, visible]);

  // 出现和消失时补上滚动位置，正在看的内容留在原处。
  useLayoutEffect(() => {
    const height = visible ? rowRef.current?.offsetHeight ?? 0 : 0;
    // 列表刚打开时会自己恢复位置，不再补。
    const change = heightRef.current === null ? 0 : height - heightRef.current;
    heightRef.current = height;
    const viewport = change ? findNoteListViewport(anchorRef.current?.parentElement ?? null) : null;
    if (viewport) viewport.scrollTop += change;
  }, [visible]);

  if (!state) return null;
  const warning = kind !== "firstSync" && kind !== "syncing" && kind !== "offline";
  const Icon = warning ? AlertTriangle : kind === "offline" ? CloudOff : RefreshCw;
  return (
    <>
      <span ref={anchorRef} role="status" aria-live="polite" className="sr-only">{announced}</span>
      {visible && (
        <button
          ref={rowRef}
          type="button"
          data-mobile-sync-status={kind}
          // 列表上只有“需要登录”直接去登录，其余都进同步设置。
          onClick={() => {
            if (state.action !== "login") { openSyncSettings(); return; }
            requestMobileAccountLogin();
            void reloadApp();
          }}
          className={cn(
            "flex min-h-[44px] w-full shrink-0 items-center gap-2 border-b border-app-border px-4 py-1.5 text-left text-xs md:hidden active:bg-app-hover",
            warning ? "text-amber-700 dark:text-amber-400" : "text-tx-secondary",
          )}
        >
          <Icon size={14} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">{text}</span>
          <ChevronRight size={14} className="shrink-0 text-tx-tertiary" aria-hidden="true" />
        </button>
      )}
    </>
  );
}
