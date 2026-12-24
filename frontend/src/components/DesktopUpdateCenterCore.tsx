import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  AlertTriangle,
  CheckCircle,
  Clock,
  Download,
  HardDrive,
  Minus,
  RefreshCw,
  Settings,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  checkForUpdates,
  getAppInfo,
  isDesktop,
  isPortableDesktop,
  onUpdaterStatus,
  openMicrosoftStoreUpdates,
  quitAndInstall,
} from "@/lib/desktopBridge";
import {
  UPDATE_AUTO_CHECK_KEY,
  UPDATE_INSTALL_ON_QUIT_KEY,
  UPDATE_LAST_CHECK_KEY,
  clampUpdatePercent,
  compactReleaseNotes,
  formatUpdateBytes,
  readBooleanPreference,
  resolveUpdatePhase,
  shouldShowAvailablePrompt,
  type DesktopUpdateSnapshot,
  writeBooleanPreference,
} from "@/lib/updateExperience";
import { DesktopHotUpdateSection } from "@/components/DesktopHotUpdate";
import { runEditorSafetyFlush } from "@/lib/editorSafetyFlush";
import "@/components/center-playful.css";



type ModalKind = "available" | "downloaded" | "error" | "installing" | null;

function readLastCheck(): string {
  if (typeof localStorage === "undefined") return "";
  return localStorage.getItem(UPDATE_LAST_CHECK_KEY) || "";
}

function saveLastCheck(value: string): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(UPDATE_LAST_CHECK_KEY, value);
}

function formatCheckTime(value: string, t: TFunction, language: string): string {
  if (!value) return t("updateUi.desktop.notChecked");
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t("updateUi.desktop.notChecked");
  return new Intl.DateTimeFormat(language, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function SwitchRow({
  checked,
  onChange,
  title,
  description,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  title: string;
  description: string;
}) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 py-2">
      <span className="min-w-0">
        <span className="block text-xs font-medium text-zinc-800 dark:text-zinc-200">{title}</span>
        <span className="mt-0.5 block text-[11px] leading-relaxed text-zinc-400 dark:text-zinc-500">
          {description}
        </span>
      </span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-accent-primary"
      />
    </label>
  );
}

function UpdateSettingsAddon({
  autoCheck,
  installOnQuit,
  lastCheck,
  snapshot,
  storeManaged,
  onOpenStoreUpdates,
  onAutoCheckChange,
  onInstallOnQuitChange,
}: {
  autoCheck: boolean;
  installOnQuit: boolean;
  lastCheck: string;
  snapshot: DesktopUpdateSnapshot | null;
  storeManaged: boolean;
  onOpenStoreUpdates: () => void;
  onAutoCheckChange: (next: boolean) => void;
  onInstallOnQuitChange: (next: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const status = localizedUpdateStatus(snapshot, t);
  if (storeManaged) return (
    <div data-nowen-update-settings="true" data-update-provider="microsoft-store"
      className="mt-3 border-t border-zinc-200/60 pt-3 dark:border-zinc-800/60">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-200">
        <ShieldCheck size={13} /> {t("updateUi.desktop.storeTitle")}
      </div>
      <p className="mt-1.5 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">
        {t("updateUi.desktop.storeHint")}
      </p>
      <button type="button" onClick={onOpenStoreUpdates}
        className="mt-2 h-9 rounded-lg border border-app-border px-3 text-xs font-medium text-tx-primary hover:bg-app-hover">
        {t("updateUi.desktop.openStore")}
      </button>
    </div>
  );
  return (
    <div
      data-nowen-update-settings="true"
      className="mt-3 border-t border-zinc-200/60 pt-3 dark:border-zinc-800/60"
    >
      <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-200">
        <Settings size={13} />
        {t("updateUi.desktop.preferences")}
      </div>
      <SwitchRow
        checked={autoCheck}
        onChange={onAutoCheckChange}
        title={t("updateUi.desktop.autoCheck")}
        description={t("updateUi.desktop.autoCheckDesc")}
      />
      <SwitchRow
        checked={installOnQuit}
        onChange={onInstallOnQuitChange}
        title={t("updateUi.desktop.installOnQuit")}
        description={t("updateUi.desktop.installOnQuitDesc")}
      />
      <div className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px] text-zinc-400 dark:text-zinc-500">
        <span>{t("updateUi.desktop.lastCheck")}</span>
        <span className="text-right">{formatCheckTime(lastCheck, t, i18n.resolvedLanguage || i18n.language)}</span>
        <span>{t("updateUi.desktop.status")}</span>
        <span className="truncate text-right" title={status}>
          {status}
        </span>
      </div>
      <DesktopHotUpdateSection />
    </div>
  );
}

function localizedUpdateStatus(snapshot: DesktopUpdateSnapshot | null, t: TFunction) {
  switch (resolveUpdatePhase(snapshot)) {
    case "checking": return t("updateUi.desktop.checking");
    case "update-available": return t("updateUi.desktop.available", { version: snapshot?.version || "?" });
    case "downloading": return t("updateUi.desktop.downloadingProgress", { percent: clampUpdatePercent(snapshot?.percent).toFixed(1) });
    case "downloaded": return t(snapshot?.installOnQuit ? "updateUi.desktop.downloadExit" : "updateUi.desktop.downloadDone");
    case "installing": return t("updateUi.desktop.installing");
    case "up-to-date": return t("updateUi.desktop.upToDate");
    case "store-managed": return t("updateUi.desktop.storeManaged");
    case "error": return t("updateUi.desktop.error", { message: snapshot?.message || t("updateUi.desktop.unknown") });
    default: return t("updateUi.desktop.idle");
  }
}

function ModalShell({
  children,
  dismissible,
  onClose,
}: {
  children: React.ReactNode;
  dismissible?: boolean;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  return createPortal(
    <div className="fixed inset-0 z-[140] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm">
      <section
        role="dialog"
        aria-modal="true"
        aria-label={t("updateUi.desktop.dialog")}
        className="nowen-center-surface relative w-full max-w-[520px] overflow-hidden rounded-3xl border border-app-border shadow-2xl"
      >
        {dismissible && onClose && (
          <button
            type="button"
            onClick={onClose}
            className="nowen-center-close absolute right-3.5 top-3.5 z-10 rounded-full p-2 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
            aria-label={t("common.close")}
          >
            <X size={17} />
          </button>
        )}
        {children}
      </section>
    </div>,
    document.body,
  );
}

export default function DesktopUpdateCenter() {
  const { t } = useTranslation();
  const desktop = isDesktop();
  const portable = isPortableDesktop();
  const [snapshot, setSnapshot] = useState<DesktopUpdateSnapshot | null>(null);
  const snapshotRef = useRef<DesktopUpdateSnapshot | null>(null);
  const [currentVersion, setCurrentVersion] = useState("");
  const [storeManaged, setStoreManaged] = useState(false);
  const [modal, setModal] = useState<ModalKind>(null);
  const [progressMinimized, setProgressMinimized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lastCheck, setLastCheck] = useState(readLastCheck);
  const [autoCheck, setAutoCheck] = useState(() => readBooleanPreference(UPDATE_AUTO_CHECK_KEY, true));
  const [installOnQuit, setInstallOnQuit] = useState(() =>
    readBooleanPreference(UPDATE_INSTALL_ON_QUIT_KEY, false),
  );
  const [settingsHost, setSettingsHost] = useState<HTMLElement | null>(null);
  const dismissedVersionsRef = useRef(new Set<string>());
  const userActionRef = useRef(false);
  const installFlushRef = useRef(false);
  const autoArmRef = useRef(false);

  const updateSnapshot = useCallback((next: DesktopUpdateSnapshot) => {
    snapshotRef.current = next;
    setSnapshot(next);
    if (next.status === "store-managed") setStoreManaged(true);
    const phase = resolveUpdatePhase(next);

    if (phase === "checking" || phase === "up-to-date" || phase === "update-available" || phase === "error") {
      const checkedAt = next.checkedAt || new Date().toISOString();
      saveLastCheck(checkedAt);
      setLastCheck(checkedAt);
    }

    if (shouldShowAvailablePrompt(next, dismissedVersionsRef.current)) {
      setProgressMinimized(false);
      setModal("available");
    } else if (phase === "downloading") {
      setModal((current) => current === "error" ? current : null);
    } else if (phase === "downloaded") {
      setProgressMinimized(false);
      setModal("downloaded");
      if (installOnQuit && !next.installOnQuit && !autoArmRef.current) {
        autoArmRef.current = true;
        void checkForUpdates().finally(() => {
          autoArmRef.current = false;
        });
      }
    } else if (phase === "installing") {
      if (!installFlushRef.current) {
        installFlushRef.current = true;
        runEditorSafetyFlush();
      }
      setModal("installing");
    } else if (phase === "error") {
      const userVisible = next.errorStage === "download" || next.errorStage === "install" || userActionRef.current;
      if (userVisible) setModal("error");
    } else if (phase === "up-to-date") {
      setModal((current) => current === "available" ? null : current);
    }

    if (phase !== "checking") {
      userActionRef.current = false;
      setBusy(false);
    }
  }, [installOnQuit]);

  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    void getAppInfo().then((info) => {
      if (!cancelled && info?.version) setCurrentVersion(info.version);
      if (!cancelled && info?.distribution === "microsoft-store") setStoreManaged(true);
    });
    const off = onUpdaterStatus((payload) => updateSnapshot(payload as DesktopUpdateSnapshot));
    return () => {
      cancelled = true;
      off();
    };
  }, [desktop, updateSnapshot]);

  useEffect(() => {
    if (!desktop || portable || storeManaged || !autoCheck) return;
    const timer = window.setTimeout(() => {
      void checkForUpdates().then((result) => {
        const returnedState = (result as unknown as { state?: DesktopUpdateSnapshot }).state;
        if (returnedState) updateSnapshot(returnedState);
      });
    }, 5500);
    return () => window.clearTimeout(timer);
  }, [desktop, portable, storeManaged, autoCheck, updateSnapshot]);

  // 复用现有“设置 → 关于”版本卡，不修改大体量 SettingsModal：在该卡片尾部挂载偏好项。
  useEffect(() => {
    if (!desktop || portable) return;
    let frame = 0;
    const findHost = () => {
      frame = 0;
      const host = document.querySelector<HTMLElement>("[data-nowen-desktop-update-host]");
      setSettingsHost((current) => current === host ? current : host);
    };
    const schedule = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(findHost);
    };
    schedule();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [desktop, portable]);

  const changeAutoCheck = useCallback((next: boolean) => {
    writeBooleanPreference(UPDATE_AUTO_CHECK_KEY, next);
    setAutoCheck(next);
  }, []);

  const changeInstallOnQuit = useCallback((next: boolean) => {
    writeBooleanPreference(UPDATE_INSTALL_ON_QUIT_KEY, next);
    setInstallOnQuit(next);
    if (next && resolveUpdatePhase(snapshotRef.current) === "downloaded" && !snapshotRef.current?.installOnQuit) {
      void checkForUpdates();
    }
  }, []);

  const invokeStateAction = useCallback(async () => {
    userActionRef.current = true;
    setBusy(true);
    try {
      const result = await checkForUpdates();
      const returnedState = (result as unknown as { state?: DesktopUpdateSnapshot }).state;
      if (returnedState) updateSnapshot(returnedState);
      if (!result.ok && !returnedState) {
        updateSnapshot({ phase: "error", status: "error", message: result.reason, errorStage: "check" });
      }
    } catch (error) {
      updateSnapshot({
        phase: "error",
        status: "error",
        message: error instanceof Error ? error.message : String(error),
        errorStage: "check",
      });
    }
  }, [updateSnapshot]);

  const dismissAvailable = useCallback(() => {
    const version = snapshotRef.current?.version;
    if (version) dismissedVersionsRef.current.add(version);
    setModal(null);
  }, []);

  const installImmediately = useCallback(async () => {
    installFlushRef.current = false;
    setBusy(true);
    try {
      await quitAndInstall();
    } catch (error) {
      updateSnapshot({
        ...snapshotRef.current,
        phase: "error",
        status: "error",
        errorStage: "install",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, [updateSnapshot]);

  const armExitInstall = useCallback(async () => {
    setBusy(true);
    userActionRef.current = true;
    try {
      const result = await checkForUpdates();
      const returnedState = (result as unknown as { state?: DesktopUpdateSnapshot }).state;
      if (returnedState) updateSnapshot(returnedState);
      setModal(null);
    } finally {
      setBusy(false);
    }
  }, [updateSnapshot]);

  const phase = resolveUpdatePhase(snapshot);
  const percent = clampUpdatePercent(snapshot?.percent);
  const releaseNotes = compactReleaseNotes(snapshot?.releaseNotes) || t("updateUi.desktop.fallbackNotes");
  const displayedCurrentVersion = snapshot?.currentVersion || currentVersion || "?";
  const latestVersion = snapshot?.version || "?";

  const settingsPortal = settingsHost ? createPortal(
    <UpdateSettingsAddon
      storeManaged={storeManaged}
      onOpenStoreUpdates={() => { void openMicrosoftStoreUpdates(); }}
      autoCheck={autoCheck}
      installOnQuit={installOnQuit}
      lastCheck={lastCheck}
      snapshot={snapshot}
      onAutoCheckChange={changeAutoCheck}
      onInstallOnQuitChange={changeInstallOnQuit}
    />,
    settingsHost,
  ) : null;

  if (!desktop || typeof document === "undefined") return null;

  let modalPortal: React.ReactNode = null;
  if (modal === "available") {
    modalPortal = (
      <ModalShell dismissible onClose={dismissAvailable}>
        <div className="p-6 sm:p-7">
          <div className="nowen-center-header mb-5 flex items-start gap-3.5 pr-8">
            <div className="nowen-center-emblem flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-accent-primary/12 text-accent-primary">
              <Download size={21} />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-tx-primary">{t("updateUi.desktop.available", { version: latestVersion })}</h2>
              <p className="mt-1 font-mono text-xs tabular-nums text-tx-tertiary">
                {t("updateUi.desktop.current", { version: displayedCurrentVersion })} · {snapshot?.platform || "desktop"}/{snapshot?.arch || "current"}
              </p>
            </div>
          </div>

          <div className="max-h-52 overflow-y-auto rounded-2xl border border-app-border bg-app-bg/70 p-4 text-sm leading-6 text-tx-secondary whitespace-pre-wrap">
            {releaseNotes}
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 rounded-2xl bg-app-hover/50 px-4 py-3 text-xs text-tx-secondary">
            <span className="flex items-center gap-1.5"><HardDrive size={13} /> {t("updateUi.desktop.packageSize")}</span>
            <span className="text-right font-mono font-medium tabular-nums text-tx-primary">{formatUpdateBytes(snapshot?.fileSize || snapshot?.total)}</span>
            <span className="flex items-center gap-1.5"><ShieldCheck size={13} /> {t("updateUi.desktop.verification")}</span>
            <span className="text-right font-medium text-emerald-600 dark:text-emerald-400">{t("updateUi.desktop.officialSource")}</span>
          </div>

          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={dismissAvailable}
              className="nowen-center-pill h-10 rounded-full border border-app-border px-5 text-sm text-tx-secondary hover:bg-app-hover"
            >
              {t("updateUi.desktop.remindLater")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void invokeStateAction()}
              className="nowen-center-pill flex h-10 items-center justify-center gap-2 rounded-full bg-accent-primary px-5 text-sm font-medium text-white shadow-sm hover:opacity-95 disabled:opacity-60"
            >
              {busy ? <RefreshCw size={15} className="animate-spin" /> : <Download size={15} className="nowen-center-tilt" />}
              {t("updateUi.desktop.updateNow")}
            </button>
          </div>
        </div>
      </ModalShell>
    );
  } else if (modal === "downloaded") {
    modalPortal = (
      <ModalShell dismissible onClose={() => setModal(null)}>
        <div className="p-6 sm:p-7">
          <div className="nowen-center-header flex items-start gap-3.5 pr-8">
            <div className="nowen-center-emblem nowen-center-pop flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
              <CheckCircle size={22} />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-tx-primary">{t("updateUi.desktop.downloaded", { version: latestVersion })}</h2>
              <p className="mt-1 text-sm leading-6 text-tx-secondary">
                {t("updateUi.desktop.downloadedHint")}
              </p>
            </div>
          </div>
          <div className="mt-5 rounded-2xl border border-app-border bg-app-bg/70 px-4 py-3 text-xs leading-5 text-tx-tertiary">
            {t("updateUi.desktop.safetyHint")}
          </div>
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              disabled={busy}
              onClick={() => void armExitInstall()}
              className="nowen-center-pill flex h-10 items-center justify-center gap-2 rounded-full border border-app-border px-5 text-sm text-tx-secondary hover:bg-app-hover disabled:opacity-60"
            >
              <Clock size={15} />
              {t("updateUi.desktop.installExit")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void installImmediately()}
              className="nowen-center-pill flex h-10 items-center justify-center gap-2 rounded-full bg-accent-primary px-5 text-sm font-medium text-white shadow-sm hover:opacity-95 disabled:opacity-60"
            >
              {busy ? <RefreshCw size={15} className="animate-spin" /> : <CheckCircle size={15} />}
              {t("updateUi.desktop.installRestart")}
            </button>
          </div>
        </div>
      </ModalShell>
    );
  } else if (modal === "error") {
    modalPortal = (
      <ModalShell dismissible onClose={() => setModal(null)}>
        <div className="p-6 sm:p-7">
          <div className="flex items-start gap-3.5 pr-8">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-500/12 text-amber-600 dark:text-amber-400">
              <AlertTriangle size={22} />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-tx-primary">{t("updateUi.desktop.errorTitle")}</h2>
              <p className="mt-1 break-words text-sm leading-6 text-tx-secondary">
                {snapshot?.message || t("updateUi.desktop.errorHint")}
              </p>
            </div>
          </div>
          <div className="mt-6 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setModal(null)}
              className="nowen-center-pill h-10 rounded-full border border-app-border px-5 text-sm text-tx-secondary hover:bg-app-hover"
            >
              {t("common.close")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void invokeStateAction()}
              className="nowen-center-pill flex h-10 items-center gap-2 rounded-full bg-accent-primary px-5 text-sm font-medium text-white shadow-sm hover:opacity-95 disabled:opacity-60"
            >
              <RefreshCw size={15} className={busy ? "animate-spin" : ""} />
              {t("updateUi.desktop.retry")}
            </button>
          </div>
        </div>
      </ModalShell>
    );
  } else if (modal === "installing") {
    modalPortal = (
      <ModalShell>
        <div className="flex flex-col items-center px-6 py-10 text-center">
          <div className="nowen-center-emblem flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-primary/12 text-accent-primary">
            <RefreshCw size={26} className="animate-spin" />
          </div>
          <h2 className="mt-5 text-lg font-semibold text-tx-primary">{t("updateUi.desktop.installing")}</h2>
          <p className="mt-2 max-w-sm text-sm leading-6 text-tx-secondary">
            {t("updateUi.desktop.installingHint")}
          </p>
        </div>
      </ModalShell>
    );
  }

  const progressPortal = phase === "downloading" ? createPortal(
    progressMinimized ? (
      <button
        type="button"
        onClick={() => setProgressMinimized(false)}
        className="nowen-center-pill fixed bottom-4 right-4 z-[125] flex items-center gap-2 rounded-full border border-app-border bg-app-surface/95 px-4 py-2.5 text-xs font-medium text-tx-primary shadow-xl backdrop-blur-xl"
      >
        <span className="h-2 w-2 rounded-full bg-accent-primary animate-pulse" aria-hidden="true" />
        <Download size={14} className="text-accent-primary" />
        <span className="font-mono tabular-nums">{t("updateUi.desktop.downloadingProgress", { percent: percent.toFixed(0) })}</span>
      </button>
    ) : (
      <aside className="nowen-center-surface fixed bottom-4 right-4 z-[125] w-[min(360px,calc(100vw-2rem))] rounded-3xl border border-app-border p-4 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent-primary animate-pulse" aria-hidden="true" />
            <div>
              <div className="text-sm font-semibold text-tx-primary">{t("updateUi.desktop.downloadingVersion", { version: latestVersion })}</div>
              <div className="mt-0.5 text-[11px] text-tx-tertiary">{t("updateUi.desktop.keepEditing")}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setProgressMinimized(true)}
            className="rounded-full p-1.5 text-tx-tertiary hover:bg-app-hover"
            aria-label={t("updateUi.desktop.minimize")}
          >
            <Minus size={15} />
          </button>
        </div>
        <div className="mt-4 h-2 overflow-hidden rounded-full bg-app-hover" role="progressbar" aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}>
          <div
            className="nowen-center-sheen h-full rounded-full bg-accent-primary transition-[width] duration-200"
            style={{ width: `${percent}%` }}
          />
        </div>
        <div className="mt-2 flex items-center justify-between font-mono text-[11px] tabular-nums text-tx-tertiary">
          <span>{formatUpdateBytes(snapshot?.transferred)} / {formatUpdateBytes(snapshot?.total || snapshot?.fileSize)}</span>
          <span>{formatUpdateBytes(snapshot?.bytesPerSecond)}/s · {percent.toFixed(1)}%</span>
        </div>
      </aside>
    ),
    document.body,
  ) : null;

  return <>{settingsPortal}{modalPortal}{progressPortal}</>;
}
