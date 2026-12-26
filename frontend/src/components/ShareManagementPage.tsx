import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  KeyRound,
  Link2,
  Loader2,
  MessageCircle,
  MessageSquareText,
  MoreHorizontal,
  Pencil,
  Power,
  PowerOff,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { createPortal } from "react-dom";
import "./ShareManagementPage.css";
import NotebookShareDialog from "@/components/NotebookShareDialog";
import ShareModal from "@/components/ShareModal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { confirm } from "@/components/ui/confirm";
import { useFolderUnlock } from "@/hooks/useFolderUnlock";
import { useSiteSettings } from "@/hooks/useSiteSettings";
import { api, getCurrentWorkspace, setCurrentWorkspace } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { revealCreatedKnowledgeTreeNote } from "@/lib/knowledgeTreeCreateVisibility";
import { MOTION_EASE, MOTION_SPRING, staggerDelay } from "@/lib/motion";
import { notebookPublicationApi } from "@/lib/notebookPublicationApi";
import {
  buildPublicWebUrl,
  resolvePublicWebOrigin,
  type PublicWebOriginResolution,
} from "@/lib/publicWebOrigin";
import {
  compactShareToken,
  isNotebookInvite,
  normalizeShareManagementResponse,
  sharePath,
  shareStatusMeta,
} from "@/lib/shareManagement";
import { readableError, toast } from "@/lib/toast";
import { openCommentCenter } from "@/lib/noteCommentNavigation";
import { cn } from "@/lib/utils";
import { useAppActions } from "@/store/AppContext";
import type {
  ShareEffectiveStatus,
  ShareManagementItem,
  ShareManagementResponse,
  SharePermission,
} from "@/types";
import { MobileBackClose, useMobileBackClose } from "@/hooks/useMobileBackClose";

const PAGE_SIZE = 20;

type PasswordFilter = "all" | "yes" | "no";
type SortKey = "updatedAt" | "createdAt" | "expiresAt" | "noteTitle";

interface ShareCardPalette {
  wellClass: string;
  accentBar: string;
  progressFill: string;
}

const SHARE_PALETTES: ShareCardPalette[] = [
  {
    wellClass: "bg-sky-500/12 text-sky-600 ring-1 ring-sky-500/20 dark:bg-sky-400/15 dark:text-sky-300",
    accentBar: "from-sky-400/75 via-cyan-400/65 to-indigo-400/75",
    progressFill: "bg-sky-500 dark:bg-sky-400",
  },
  {
    wellClass: "bg-violet-500/12 text-violet-600 ring-1 ring-violet-500/20 dark:bg-violet-400/15 dark:text-violet-300",
    accentBar: "from-violet-400/75 via-fuchsia-400/65 to-sky-400/75",
    progressFill: "bg-violet-500 dark:bg-violet-400",
  },
  {
    wellClass: "bg-emerald-500/12 text-emerald-600 ring-1 ring-emerald-500/20 dark:bg-emerald-400/15 dark:text-emerald-300",
    accentBar: "from-emerald-400/75 via-teal-400/65 to-cyan-400/75",
    progressFill: "bg-emerald-500 dark:bg-emerald-400",
  },
  {
    wellClass: "bg-amber-500/14 text-amber-600 ring-1 ring-amber-500/25 dark:bg-amber-400/15 dark:text-amber-300",
    accentBar: "from-amber-400/80 via-orange-400/65 to-rose-400/70",
    progressFill: "bg-amber-500 dark:bg-amber-400",
  },
  {
    wellClass: "bg-rose-500/12 text-rose-600 ring-1 ring-rose-500/20 dark:bg-rose-400/15 dark:text-rose-300",
    accentBar: "from-rose-400/75 via-pink-400/65 to-violet-400/75",
    progressFill: "bg-rose-500 dark:bg-rose-400",
  },
];

function pickSharePalette(seed: string): ShareCardPalette {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  }
  return SHARE_PALETTES[Math.abs(hash) % SHARE_PALETTES.length];
}

function getStatusDotClass(status: "all" | ShareEffectiveStatus) {
  switch (status) {
    case "active":
      return "bg-emerald-500 dark:bg-emerald-400";
    case "disabled":
      return "bg-slate-400 dark:bg-slate-500";
    case "expired":
      return "bg-amber-500 dark:bg-amber-400";
    case "exhausted":
      return "bg-rose-500 dark:bg-rose-400";
    default:
      return "bg-sky-500 dark:bg-sky-400";
  }
}

function renderShareIcon({ resourceType, permission }: ShareManagementItem) {
  if (resourceType === "notebook") return <Folder size={17} />;
  if (permission === "comment") return <MessageCircle size={17} />;
  if (permission === "edit" || permission === "edit_auth") return <Pencil size={16} />;
  return <Eye size={17} />;
}

/** 同一个目录可以同时有公开链接和邀请链接，标题相同，要能一眼分清。 */
function DirectoryLinkTag({ item }: { item: ShareManagementItem }) {
  const { t } = useTranslation();
  if (item.resourceType !== "notebook") return null;
  return (
    <span className="shrink-0 rounded-md bg-amber-500/12 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-400/15 dark:text-amber-300">
      {isNotebookInvite(item) ? t("shareManagementUi.directoryInvite") : t("shareManagementUi.directoryPublic")}
    </span>
  );
}

function shareProtectionLabel(t: TFunction, item: ShareManagementItem): string {
  if (isNotebookInvite(item)) return t("shareManagementUi.joinAfterLogin");
  return item.hasPassword ? t("shareManagementUi.passwordSet") : t("shareManagementUi.noPassword");
}

function localizedUsage(t: TFunction, item: ShareManagementItem): string | null {
  if (item.resourceType === "notebook" && !isNotebookInvite(item)) return null;
  const usage = `${item.viewCount} / ${item.maxViews ?? t("shareManagementUi.unlimited")}`;
  return isNotebookInvite(item) ? t("shareManagementUi.joined", { usage }) : usage;
}
function localizedDate(t: TFunction, locale: string | undefined, value: string | null | undefined): string {
  if (!value) return t("shareManagementUi.noExpiry");
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale || "zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(date);
}
function StatusBadge({ status }: { status: ShareEffectiveStatus }) {
  const { t } = useTranslation();
  const meta = shareStatusMeta(status);
  const isActive = status === "active";
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium shadow-xs",
        meta.className,
      )}
    >
      <span className="relative flex h-1.5 w-1.5">
        {isActive && (
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
        )}
        <span className={cn("relative inline-flex h-1.5 w-1.5 rounded-full", getStatusDotClass(status))} />
      </span>
      {t(`shareManagementUi.${status}`)}
    </span>
  );
}

/** 俏皮拟人化「纸飞机传送门」空状态插画：悬停轻浮，点击翻转卖萌。 */
function PlayfulSharePortal({ onBoop }: { onBoop: () => void }) {
  const [boops, setBoops] = useState(0);

  return (
    <motion.button
      type="button"
      tabIndex={-1}
      aria-hidden="true"
      onClick={() => {
        setBoops((count) => count + 1);
        onBoop();
      }}
      className="group relative mx-auto mb-5 flex h-32 w-32 cursor-pointer items-center justify-center rounded-full focus:outline-none"
      whileHover={{ scale: 1.07 }}
      whileTap={{ scale: 0.93 }}
      animate={boops > 0 ? { y: [0, -12, 0], rotate: [0, -8, 8, 0] } : { y: [0, -4, 0] }}
      transition={boops > 0
        ? { duration: 0.45, ease: MOTION_EASE.enter }
        : { duration: 3.4, repeat: Infinity, ease: "easeInOut" }}
    >
      <span className="pointer-events-none absolute inset-1.5 rounded-full bg-gradient-to-tr from-sky-400/22 via-cyan-400/18 to-violet-400/22 blur-xl" />

      <motion.span
        className="pointer-events-none absolute right-2 top-3 text-amber-400 dark:text-amber-300"
        animate={{ y: [0, -5, 0], rotate: [0, 16, 0], opacity: [0.65, 1, 0.65] }}
        transition={{ duration: 2.5, repeat: Infinity, ease: "easeInOut" }}
      >
        <Sparkles size={16} />
      </motion.span>
      <motion.span
        className="pointer-events-none absolute left-2 top-6 h-2.5 w-2.5 rounded-full bg-sky-400/60"
        animate={{ scale: [1, 1.35, 1], opacity: [0.5, 0.95, 0.5] }}
        transition={{ duration: 2.3, repeat: Infinity, ease: "easeInOut" }}
      />
      <motion.span
        className="pointer-events-none absolute bottom-4 right-3 h-2 w-2 rounded-full bg-violet-400/60"
        animate={{ y: [0, 4, 0], opacity: [0.45, 0.9, 0.45] }}
        transition={{ duration: 2.8, repeat: Infinity, ease: "easeInOut", delay: 0.35 }}
      />

      <svg viewBox="0 0 112 112" className="relative h-24 w-24 drop-shadow-sm" fill="none">
        {/* 传送门光环 */}
        <circle
          cx="56"
          cy="58"
          r="34"
          className="fill-sky-500/10 stroke-sky-400/45 dark:fill-sky-400/12 dark:stroke-sky-300/45"
          strokeWidth="2.5"
          strokeDasharray="6 5"
        />
        <circle
          cx="56"
          cy="58"
          r="26"
          className="fill-app-elevated stroke-sky-500/35 dark:stroke-sky-300/40"
          strokeWidth="2"
        />

        {/* 纸飞机小翼 */}
        <g className="origin-center transition-transform duration-300 group-hover:translate-x-0.5 group-hover:-translate-y-1 group-hover:rotate-6">
          <path
            d="M36 57L76 41L64 74L54 62L36 57Z"
            className="fill-sky-500/20 stroke-sky-600 dark:fill-sky-400/25 dark:stroke-sky-300"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          <path
            d="M76 41L54 62L55 71"
            className="stroke-sky-600 dark:stroke-sky-300"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>

        {/* 小微笑脸颊点缀 */}
        <circle cx="48" cy="79" r="2.2" className="fill-tx-primary/70" />
        <circle cx="64" cy="79" r="2.2" className="fill-tx-primary/70" />
        <path
          d="M52.5 81.5C54 83.5 58 83.5 59.5 81.5"
          className="stroke-tx-primary/70"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <circle cx="43.5" cy="81" r="2.6" className="fill-rose-400/40" />
        <circle cx="68.5" cy="81" r="2.6" className="fill-rose-400/40" />
      </svg>
    </motion.button>
  );
}

const PORTAL_BOOP_LINES = ["boop1", "boop2", "boop3"] as const;

function ShareActions({ item, copied, onCopy, onEdit, items }: {
  item: ShareManagementItem;
  copied: boolean;
  onCopy: () => void;
  onEdit: () => void;
  items: { label: string; icon: React.ReactNode; onClick: () => void; danger?: boolean }[];
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !menuRef.current) return;
    const anchor = triggerRef.current.getBoundingClientRect();
    const menu = menuRef.current.getBoundingClientRect();
    setPosition({
      left: Math.max(8, Math.min(anchor.right - menu.width, window.innerWidth - menu.width - 8)),
      top: anchor.bottom + menu.height + 8 <= window.innerHeight
        ? anchor.bottom + 6 : Math.max(8, anchor.top - menu.height - 6),
    });
    menuRef.current.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target) && !triggerRef.current?.contains(event.target)) close();
    };
    const scroll = (event: Event) => {
      if (!(event.target instanceof Node) || !menuRef.current?.contains(event.target)) close();
    };
    const resize = () => close();
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); close(true); return; }
      if (event.key === "Tab") { close(); return; }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') || []);
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
        : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", keyboard);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", keyboard);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", resize);
    };
  }, [close, open]);

  return (
    <div className="share-actions flex shrink-0 items-center justify-end gap-1.5">
      <button
        type="button"
        aria-label={t("shareManagementUi.copyLink")}
        title={copied ? t("shareManagementUi.copiedLink") : t("shareManagementUi.copyLink")}
        onClick={onCopy}
        className={cn("share-primary-action", copied && "is-copied")}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
        <span className="share-action-label">{copied ? t("shareManagementUi.copied") : t("shareManagementUi.copyLink")}</span>
      </button>
      <button
        type="button"
        aria-label={t("shareManagementUi.editShare")}
        title={t("shareManagementUi.editShare")}
        onClick={onEdit}
        className="share-primary-action"
      >
        <Pencil size={14} />
        <span className="share-action-label">{t("shareManagementUi.settings")}</span>
      </button>
      <button
        ref={triggerRef}
        type="button"
        aria-label={t("shareManagementUi.moreActions")}
        title={t("shareManagementUi.moreActions")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
        className="share-more-action"
      >
        <MoreHorizontal size={16} />
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={t("shareManagementUi.moreFor", { title: item.noteTitle || t("shareManagementUi.links") })}
          style={position}
          className="fixed z-[100] w-56 max-w-[calc(100vw-16px)] max-h-[min(360px,calc(100dvh-16px))] overflow-y-auto rounded-2xl border border-app-border/80 bg-app-elevated/95 p-1.5 shadow-xl backdrop-blur-xl"
        >
          <MobileBackClose onBack={close} />
          <div className="mb-1 rounded-xl bg-app-hover/60 px-3 py-2 text-xs text-tx-tertiary">
            <span>{t("shareManagementUi.token")}</span>
            <code className="mt-0.5 block truncate font-mono text-[11px] text-tx-secondary" title={item.shareToken}>
              {compactShareToken(item.shareToken)}
            </code>
          </div>
          {items.map((action) => (
            <button
              key={action.label}
              role="menuitem"
              type="button"
              onClick={() => { close(true); action.onClick(); }}
              className={cn(
                "flex h-9 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
                action.danger
                  ? "text-accent-danger hover:bg-rose-500/10"
                  : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
              )}
            >
              {action.icon}
              {action.label}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}

function getOriginRiskCopy(t: TFunction, publicOrigin: PublicWebOriginResolution) {
  switch (publicOrigin.risk) {
    case "localhost":
      return {
        label: t("shareManagementUi.localLabel"),
        message: t("shareManagementUi.localMessage"),
      };
    case "private-network":
      return {
        label: t("shareManagementUi.privateLabel"),
        message: t("shareManagementUi.privateMessage"),
      };
    case "protected-gateway":
      return {
        label: t("shareManagementUi.gatewayLabel"),
        message: t("shareManagementUi.gatewayMessage"),
      };
    default:
      return {
        label: t("shareManagementUi.verifyLabel"),
        message: t("shareManagementUi.verifyMessage"),
      };
  }
}

function PublicOriginRiskControl({
  publicOrigin,
  configuredOrigin,
  updatePublicWebOrigin,
  variant,
}: {
  publicOrigin: PublicWebOriginResolution;
  configuredOrigin: string;
  updatePublicWebOrigin: (origin: string) => Promise<void>;
  variant: "banner" | "badge";
}) {
  const [open, setOpen] = useState(false);
  const [canManage, setCanManage] = useState<boolean | null>(null);
  const [originDraft, setOriginDraft] = useState(configuredOrigin);
  const [saving, setSaving] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const { t } = useTranslation();
  const copy = getOriginRiskCopy(t, publicOrigin);

  useEffect(() => {
    let cancelled = false;
    api.getMe()
      .then((user) => {
        if (!cancelled) setCanManage(user.role === "admin");
      })
      .catch(() => {
        if (!cancelled) setCanManage(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setOriginDraft(configuredOrigin);
  }, [configuredOrigin]);

  useMobileBackClose(open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("touchstart", handlePointerDown, { passive: true });
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("touchstart", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const saveOrigin = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await updatePublicWebOrigin(originDraft.trim());
      toast.success(originDraft.trim() ? t("shareManagementUi.originSaved") : t("shareManagementUi.originReset"));
      setOpen(false);
    } catch (error: any) {
      toast.error(error?.message || t("shareManagementUi.originSaveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const copyOrigin = async () => {
    if (!publicOrigin.origin) return;
    const ok = await copyText(publicOrigin.origin);
    if (ok) {
      toast.success(t("shareManagementUi.originCopied"));
    } else {
      toast.error(t("shareManagementUi.copyFailed"));
    }
  };

  const panel = open && (
    <motion.div
      role="dialog"
      aria-label={t("shareManagementUi.originDetails")}
      initial={{ opacity: 0, y: -6, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.18, ease: MOTION_EASE.enter }}
      className={cn(
        "absolute z-40 mt-2 w-[min(368px,calc(100vw-2rem))] rounded-2xl border border-app-border/80 bg-app-elevated/95 p-4 text-left shadow-2xl backdrop-blur-xl",
        variant === "banner" ? "left-0 sm:left-auto sm:right-0" : "right-0",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-tx-primary">{copy.label}</p>
          <p className="mt-1 text-xs leading-5 text-tx-secondary">{copy.message}</p>
        </div>
        <button
          type="button"
          aria-label={t("shareManagementUi.closeOriginDetails")}
          onClick={() => setOpen(false)}
          className="rounded-lg p-1 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary"
        >
          <X size={15} />
        </button>
      </div>

      <div className="mt-3 rounded-xl border border-app-border/60 bg-app-hover/55 p-3">
        <div className="flex items-center justify-between gap-3 text-[11px] text-tx-tertiary">
          <span>{t("shareManagementUi.originSource")}</span>
          <span className="font-medium text-tx-secondary">{t(`shareManagementUi.origin${({ settings: "Settings", environment: "Environment", build: "Build", current: "Current", relative: "Relative" })[publicOrigin.source]}`)}</span>
        </div>
        <div className="mt-2 flex items-start gap-2">
          <code className="min-w-0 flex-1 break-all font-mono text-xs text-tx-secondary">
            {publicOrigin.origin || t("shareManagementUi.originRelative")}
          </code>
          {publicOrigin.origin && (
            <button
              type="button"
              aria-label={t("shareManagementUi.originCopy")}
              title={t("shareManagementUi.originCopy")}
              onClick={() => void copyOrigin()}
              className="shrink-0 rounded-lg p-1 text-tx-tertiary transition-colors hover:bg-app-surface hover:text-tx-primary"
            >
              <Copy size={14} />
            </button>
          )}
        </div>
      </div>

      {canManage ? (
        <div className="mt-3">
          <label className="text-xs font-medium text-tx-secondary" htmlFor="share-public-origin">
            {t("shareManagementUi.originIndependent")}
          </label>
          <div className="mt-1.5 flex gap-2">
            <Input
              id="share-public-origin"
              value={originDraft}
              onChange={(event) => setOriginDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void saveOrigin();
              }}
              placeholder="https://note.example.com"
              className="h-9 min-w-0 flex-1 rounded-xl text-xs"
            />
            <Button size="sm" disabled={saving} onClick={() => void saveOrigin()} className="h-9 shrink-0 rounded-xl">
              {saving && <Loader2 size={13} className="mr-1 animate-spin" />}
              {t("common.save")}
            </Button>
          </div>
          <p className="mt-1.5 text-[11px] leading-4 text-tx-tertiary">
            {t("shareManagementUi.originHint")}
          </p>
        </div>
      ) : canManage === false ? (
        <p className="mt-3 text-xs leading-5 text-tx-tertiary">
          {t("shareManagementUi.originForbidden")}
        </p>
      ) : (
        <div className="mt-3 flex items-center text-xs text-tx-tertiary">
          <Loader2 size={13} className="mr-1.5 animate-spin" />
          {t("shareManagementUi.originChecking")}
        </div>
      )}

      <p className="mt-3 border-t border-app-border/70 pt-3 text-[11px] leading-4 text-tx-tertiary">
        {t("shareManagementUi.originVerify")}
      </p>
    </motion.div>
  );

  if (variant === "banner") {
    return (
      <div ref={rootRef} className="relative">
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, ease: MOTION_EASE.enter }}
          className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-2xl border border-amber-400/35 bg-gradient-to-r from-amber-500/[0.09] via-orange-400/[0.06] to-amber-500/[0.09] px-3.5 py-2 text-xs text-amber-800 shadow-xs backdrop-blur-sm sm:flex-row sm:items-center sm:justify-between dark:border-amber-400/25 dark:text-amber-200"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 ring-1 ring-amber-500/25 dark:text-amber-300">
              <AlertTriangle size={15} />
            </span>
            <span className="share-origin-full font-medium leading-5">{copy.message}</span>
            <span className="share-origin-short font-medium leading-5" title={copy.message}>{copy.label}</span>
          </div>
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            className="ml-auto inline-flex h-8 shrink-0 items-center rounded-xl bg-amber-500/15 px-3 text-xs font-semibold text-amber-800 transition-all hover:bg-amber-500/25 active:scale-95 dark:bg-amber-400/15 dark:text-amber-200 dark:hover:bg-amber-400/25"
          >
            {t("shareManagementUi.originConfigure")}
          </button>
        </motion.div>
        {panel}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/[0.08] px-3 text-xs font-medium text-amber-700 transition-all hover:bg-amber-500/15 active:scale-95 dark:text-amber-200"
      >
        <AlertTriangle size={14} />
        {copy.label}
      </button>
      {panel}
    </div>
  );
}

export default function ShareManagementPage() {
  const { t, i18n } = useTranslation();
  const actions = useAppActions();
  const { siteConfig, updatePublicWebOrigin } = useSiteSettings();
  const [data, setData] = useState<ShareManagementResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [searchDraft, setSearchDraft] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"all" | ShareEffectiveStatus>("all");
  const [permission, setPermission] = useState<"all" | SharePermission>("all");
  const [password, setPassword] = useState<PasswordFilter>("all");
  const [sort, setSort] = useState<SortKey>("updatedAt");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<ShareManagementItem | null>(null);
  const { withFolderUnlock, folderUnlockDialog } = useFolderUnlock(t("shareManagementUi.unlockHint"));
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [boopIndex, setBoopIndex] = useState<number | null>(null);
  const requestSequence = useRef(0);
  const foregroundPendingRef = useRef(false);
  const lastFocusRefreshRef = useRef(0);
  const copiedTimerRef = useRef<number | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterId = useId();
  const filterButtonRef = useRef<HTMLButtonElement>(null);

  const publicOrigin = resolvePublicWebOrigin({
    runtimeOrigin: siteConfig.publicWebOrigin,
    runtimeSource: siteConfig.publicWebOriginSource,
  });
  const originOptions = {
    runtimeOrigin: siteConfig.publicWebOrigin,
    runtimeSource: siteConfig.publicWebOriginSource,
  };

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPage(1);
      setQuery(searchDraft.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchDraft]);

  // background 用于切回窗口时的自动刷新：不显示加载状态，失败时页面保持原样。
  const load = useCallback(async (silent = false, background = false) => {
    const sequence = ++requestSequence.current;
    if (!background) {
      foregroundPendingRef.current = true;
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError("");
    }
    try {
      const response = await api.getShareManagement({
        q: query || undefined,
        status: status === "all" ? undefined : status,
        permission: permission === "all" ? undefined : permission,
        hasPassword: password === "all" ? undefined : password === "yes",
        sort,
        order,
        page,
        pageSize: PAGE_SIZE,
      });
      if (sequence === requestSequence.current) {
        setData(normalizeShareManagementResponse(response, page, PAGE_SIZE));
        setError("");
      }
    } catch (loadError: any) {
      // 自动刷新顶替了还没返回的加载时，用户仍在等结果，失败也要报错。
      if (sequence === requestSequence.current && (!background || foregroundPendingRef.current)) {
        setError(readableError(loadError?.message || t("shareManagementUi.loadFailed")));
      }
    } finally {
      if (sequence === requestSequence.current) {
        foregroundPendingRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [order, page, password, permission, query, sort, status, t]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const onWorkspaceChanged = () => {
      setPage(1);
      void load(true);
    };
    window.addEventListener("nowen:workspace-changed", onWorkspaceChanged);
    return () => window.removeEventListener("nowen:workspace-changed", onWorkspaceChanged);
  }, [load]);

  useEffect(() => {
    const refreshOnReturn = () => {
      if (document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < 500) return;
      lastFocusRefreshRef.current = now;
      void load(true, true);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refreshOnReturn();
    };
    window.addEventListener("focus", refreshOnReturn);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("focus", refreshOnReturn);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [load]);

  const pageCount = Math.max(1, Math.ceil((data?.total || 0) / PAGE_SIZE));
  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);

  const stats = data?.stats || { total: 0, active: 0, disabled: 0, expired: 0, exhausted: 0 };
  const statusTabs: { key: "all" | ShareEffectiveStatus; label: string; count: number }[] = [
    { key: "all", label: t("shareManagementUi.all"), count: stats.total },
    { key: "active", label: t("shareManagementUi.active"), count: stats.active },
    { key: "disabled", label: t("shareManagementUi.disabled"), count: stats.disabled },
    { key: "expired", label: t("shareManagementUi.expired"), count: stats.expired },
    { key: "exhausted", label: t("shareManagementUi.exhausted"), count: stats.exhausted },
  ];
  const activeFilterCount = Number(permission !== "all") + Number(password !== "all");
  const hasFilters = Boolean(searchDraft.trim() || status !== "all" || activeFilterCount);
  const resetFilters = () => {
    setSearchDraft(""); setQuery(""); setStatus("all"); setPermission("all"); setPassword("all"); setPage(1);
  };

  const shareUrl = (item: ShareManagementItem) => buildPublicWebUrl(sharePath(item), originOptions);

  const copyLink = async (item: ShareManagementItem) => {
    const ok = await copyText(shareUrl(item));
    if (ok) {
      toast.success(t("shareManagementUi.shareCopied"));
      setCopiedId(item.id);
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        setCopiedId((current) => (current === item.id ? null : current));
      }, 1800);
    } else {
      toast.error(t("shareManagementUi.copyFailed"));
    }
  };

  const mutate = async (action: () => Promise<unknown>, success: string) => {
    try {
      await withFolderUnlock(action);
      toast.success(success);
      await load(true);
    } catch (mutationError: any) {
      toast.error(mutationError?.message || t("shareManagementUi.operationFailed"));
    }
  };

  const toggleShare = async (item: ShareManagementItem) => {
    const active = Boolean(item.isActive);
    if (active) {
      const accepted = await confirm({
        title: t("shareManagementUi.disableConfirm"),
        description: t("shareManagementUi.disableDescription"),
        danger: true,
      });
      if (!accepted) return;
    }
    await mutate(
      () => api.updateShare(item.id, { isActive: active ? 0 : 1 }),
      active ? t("shareManagementUi.shareDisabled") : t("shareManagementUi.shareEnabled"),
    );
  };

  const rotateShare = async (item: ShareManagementItem) => {
    const accepted = await confirm({
      title: t("shareManagementUi.rotateConfirm"),
      description: t("shareManagementUi.rotateDescription"),
      danger: true,
    });
    if (!accepted) return;
    await mutate(() => api.updateShare(item.id, { rotateToken: true }), t("shareManagementUi.rotateDone"));
  };

  const resetViews = async (item: ShareManagementItem) => {
    const accepted = await confirm({
      title: t("shareManagementUi.resetViewsConfirm"),
      description: t("shareManagementUi.resetViewsDescription"),
    });
    if (!accepted) return;
    await mutate(() => api.updateShare(item.id, { resetViews: true }), t("shareManagementUi.resetViewsDone"));
  };

  const removeShare = async (item: ShareManagementItem) => {
    const accepted = await confirm({
      title: t("shareManagementUi.deleteConfirm"),
      description: t("shareManagementUi.deleteDescription"),
      danger: true,
    });
    if (!accepted) return;
    await mutate(() => api.deleteShare(item.id), t("shareManagementUi.deleteDone"));
  };

  const closeDirectoryLink = async (item: ShareManagementItem) => {
    const notebookId = item.notebookId;
    if (!notebookId) return;
    const invite = isNotebookInvite(item);
    const accepted = await confirm({
      title: invite ? t("shareManagementUi.closeInviteConfirm") : t("shareManagementUi.closePublicConfirm"),
      description: invite ? t("shareManagementUi.closeInviteDesc") : t("shareManagementUi.closePublicDesc"),
      confirmText: t("shareManagementUi.closeLink"),
      danger: true,
    });
    if (!accepted) return;
    await mutate(
      () => invite ? api.deleteNotebookShareLink(notebookId) : notebookPublicationApi.revokePublication(notebookId),
      invite ? t("shareManagementUi.inviteClosed") : t("shareManagementUi.publicClosed"),
    );
  };

  const openDirectory = (item: ShareManagementItem) => {
    if (!item.notebookId) return;
    const workspaceId = item.workspaceId || "personal";
    if (workspaceId !== (getCurrentWorkspace() || "personal")) {
      setCurrentWorkspace(workspaceId);
      window.dispatchEvent(new CustomEvent("nowen:workspace-changed", { detail: { workspaceId } }));
    }
    const nodeId = `notebook:${item.notebookId}`;
    actions.setSelectedNotebook(item.notebookId);
    actions.setSelectedKnowledgeTreeParent(nodeId);
    actions.clearSelectedTags();
    actions.setSearchQuery("");
    actions.setViewMode("notebook");
    actions.setMobileView("list");
    revealCreatedKnowledgeTreeNote(nodeId, nodeId);
  };

  const openNote = async (item: ShareManagementItem) => {
    if (item.resourceType === "notebook") {
      openDirectory(item);
      return;
    }
    if (item.noteMissing || item.noteIsTrashed) {
      toast.warning(item.noteMissing ? t("shareManagementUi.contentMissing") : t("shareManagementUi.contentTrashed"));
      return;
    }
    if (item.resourceType === "mindmap" && item.mindmapId) {
      const { pushMindMapAppPath } = await import("@/lib/mindMapDeepLink");
      pushMindMapAppPath(item.mindmapId);
      window.dispatchEvent(new PopStateEvent("popstate"));
      return;
    }
    if (!item.noteId) return;
    try {
      const note = await api.getNote(item.noteId);
      actions.setActiveNote(note);
      actions.setViewMode("all");
      actions.setMobileView("editor");
    } catch (openError: any) {
      toast.error(openError?.message || t("shareManagementUi.cannotOpen"));
    }
  };

  const renderActions = (item: ShareManagementItem) => (
    <ShareActions
      item={item}
      copied={copiedId === item.id}
      onCopy={() => void copyLink(item)}
      onEdit={() => setEditing(item)}
      items={[
        { label: t("shareManagementUi.openShare"), icon: <ExternalLink size={15} />, onClick: () => { window.open(shareUrl(item), "_blank", "noopener,noreferrer"); } },
        // 目录链接关闭后不能恢复，也没有访问计数，因此没有停用/启用、重置和轮换。
        ...(item.resourceType === "notebook" ? [
          { label: t("shareManagementUi.openDirectory"), icon: <Folder size={15} />, onClick: () => openDirectory(item) },
          { label: t("shareManagementUi.closeLink"), icon: <PowerOff size={15} />, danger: true, onClick: () => void closeDirectoryLink(item) },
        ] : [
          { label: t("shareManagementUi.openNote"), icon: <FileText size={15} />, onClick: () => void openNote(item) },
          { label: item.isActive ? t("shareManagementUi.disableShare") : t("shareManagementUi.enableShare"), icon: item.isActive ? <PowerOff size={15} /> : <Power size={15} />, onClick: () => void toggleShare(item) },
          { label: t("shareManagementUi.resetViews"), icon: <RefreshCw size={15} />, onClick: () => void resetViews(item) },
          { label: t("shareManagementUi.rotateLink"), icon: <RotateCcw size={15} />, onClick: () => void rotateShare(item) },
          { label: t("shareManagementUi.deleteShare"), icon: <Trash2 size={15} />, danger: true, onClick: () => void removeShare(item) },
        ]),
      ]}
    />
  );

  const showLocalhostBanner = publicOrigin.risk === "localhost";
  const showHeaderRisk = publicOrigin.risk !== "none" && !showLocalhostBanner;

  const headerSubtitle = stats.total === 0
    ? t("shareManagementUi.headerEmpty")
    : stats.active > 0
      ? t("shareManagementUi.headerActive", { count: stats.active })
      : t("shareManagementUi.headerInactive");

  return (
    <div className="share-management relative min-h-0 min-w-0 flex-1 overflow-y-auto bg-app-bg">
      {/* 柔和极光背景装饰 */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-72 overflow-hidden">
        <div className="absolute -top-24 left-1/4 h-64 w-80 rounded-full bg-sky-400/12 blur-3xl dark:bg-sky-500/12" />
        <div className="absolute -top-16 right-1/4 h-56 w-72 rounded-full bg-violet-400/10 blur-3xl dark:bg-violet-500/12" />
        <div className="absolute top-6 left-1/2 h-40 w-64 -translate-x-1/2 rounded-full bg-cyan-400/8 blur-3xl dark:bg-emerald-500/8" />
      </div>

      <div
        className="relative mx-auto w-full max-w-6xl space-y-4 px-4 py-5 sm:px-6 sm:py-6"
        style={{ paddingBottom: "max(24px, env(safe-area-inset-bottom))" }}
      >
        {/* 灵动头部 */}
        <motion.header
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, ease: MOTION_EASE.enter }}
          className="flex flex-wrap items-start justify-between gap-3 sm:items-center"
        >
          <div className="flex items-center gap-3.5">
            <motion.div
              whileHover={{ rotate: [0, -10, 10, -4, 0], scale: 1.07 }}
              whileTap={{ scale: 0.93 }}
              transition={{ duration: 0.45 }}
              className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-500/20 via-cyan-400/18 to-violet-500/20 text-sky-600 shadow-sm ring-1 ring-sky-500/20 dark:from-sky-400/25 dark:via-cyan-400/20 dark:to-violet-400/25 dark:text-sky-300 dark:ring-sky-400/30"
            >
              <Link2 size={22} />
              {stats.active > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-3 w-3">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex h-3 w-3 rounded-full border-2 border-app-bg bg-emerald-500" />
                </span>
              )}
            </motion.div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-bold tracking-tight text-tx-primary">{t("shareManagementUi.heading")}</h1>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/20 bg-sky-500/10 px-2.5 py-0.5 text-xs font-medium text-sky-700 tabular-nums dark:border-sky-400/25 dark:bg-sky-400/15 dark:text-sky-300">
                  {t("shareManagementUi.total", { count: stats.total })}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-tx-secondary">{headerSubtitle}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            {showHeaderRisk && (
              <PublicOriginRiskControl
                publicOrigin={publicOrigin}
                configuredOrigin={siteConfig.publicWebOrigin}
                updatePublicWebOrigin={updatePublicWebOrigin}
                variant="badge"
              />
            )}
            <motion.button
              type="button"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              onClick={openCommentCenter}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-app-border/80 bg-app-elevated/80 px-3 text-xs font-medium text-tx-secondary shadow-xs backdrop-blur-sm transition-colors hover:border-accent-primary/35 hover:bg-app-surface hover:text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
            >
              <MessageSquareText size={14} className="text-sky-500 dark:text-sky-400" />
              {t("shareManagementUi.comments")}
            </motion.button>
            <motion.button
              type="button"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              onClick={() => void load(true)}
              disabled={refreshing}
              className="group inline-flex h-9 items-center gap-1.5 rounded-xl border border-app-border/80 bg-app-elevated/80 px-3 text-xs font-medium text-tx-secondary shadow-xs backdrop-blur-sm transition-colors hover:border-accent-primary/35 hover:bg-app-surface hover:text-tx-primary disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
            >
              {refreshing ? (
                <Loader2 size={14} className="animate-spin text-accent-primary" />
              ) : (
                <RefreshCw size={14} className="transition-transform duration-300 group-hover:rotate-180" />
              )}
              {t("shareManagementUi.refresh")}
            </motion.button>
          </div>
        </motion.header>

        {showLocalhostBanner && (
          <PublicOriginRiskControl
            publicOrigin={publicOrigin}
            configuredOrigin={siteConfig.publicWebOrigin}
            updatePublicWebOrigin={updatePublicWebOrigin}
            variant="banner"
          />
        )}

        {/* 磨砂控制台：滑动状态胶囊 + 搜索与筛选 */}
        <motion.section
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, delay: 0.04, ease: MOTION_EASE.enter }}
          className="overflow-hidden rounded-2xl border border-app-border/80 bg-app-elevated/75 shadow-sm backdrop-blur-md"
        >
          <div
            role="group"
            aria-label={t("shareManagementUi.filterStatus")}
            className="flex items-center gap-1 overflow-x-auto border-b border-app-border/70 bg-app-bg/35 p-1.5"
          >
            {statusTabs.map((tab) => {
              const active = status === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  aria-label={tab.label}
                  aria-pressed={active}
                  onClick={() => { setPage(1); setStatus(tab.key); }}
                  className={cn(
                    "relative flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-3.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
                    active ? "font-semibold text-tx-primary" : "text-tx-secondary hover:text-tx-primary",
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="share-status-pill"
                      transition={MOTION_SPRING.snappy}
                      className="absolute inset-0 rounded-xl bg-app-surface shadow-xs ring-1 ring-app-border/80"
                    />
                  )}
                  <span className={cn("relative z-10 h-1.5 w-1.5 rounded-full", getStatusDotClass(tab.key))} />
                  <span className="relative z-10">{tab.label}</span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "relative z-10 rounded-full px-1.5 py-0.2 text-[11px] tabular-nums transition-colors",
                      active
                        ? "bg-accent-primary/12 text-accent-primary"
                        : "bg-app-hover/80 text-tx-tertiary",
                    )}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="share-management-toolbar flex flex-wrap items-center gap-2 p-2.5">
            <label className="share-search-field relative min-w-[180px] flex-1">
              <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-tx-tertiary" />
              <Input
                aria-label={t("shareManagementUi.search")}
                value={searchDraft}
                onChange={(event) => setSearchDraft(event.target.value)}
                placeholder={t("shareManagementUi.searchPlaceholder")}
                className="h-10 rounded-xl border-app-border/70 bg-app-surface/85 pl-9 pr-8 text-sm shadow-none transition-all focus-visible:border-accent-primary/50 focus-visible:bg-app-surface"
              />
              {searchDraft && (
                <button
                  type="button"
                  aria-label={t("shareManagementUi.clearSearchInput")}
                  onClick={() => { setSearchDraft(""); setQuery(""); setPage(1); }}
                  className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary"
                >
                  <X size={13} />
                </button>
              )}
            </label>

            <Button
              ref={filterButtonRef}
              size="sm"
              variant="ghost"
              className={cn(
                "share-filter-toggle h-10 gap-1.5 rounded-xl border px-3 transition-all",
                filtersOpen || activeFilterCount > 0
                  ? "border-accent-primary/35 bg-accent-primary/10 text-accent-primary hover:bg-accent-primary/15"
                  : "border-app-border/70 bg-app-surface/75 text-tx-secondary hover:bg-app-surface hover:text-tx-primary",
              )}
              aria-label={t("shareManagementUi.filterShares")}
              aria-expanded={filtersOpen}
              aria-controls={filtersOpen ? filterId : undefined}
              onClick={() => setFiltersOpen((value) => !value)}
            >
              <SlidersHorizontal size={14} />
              {t("shareManagementUi.filter")}
              {activeFilterCount > 0 && (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent-primary px-1 text-[10px] font-semibold text-white">
                  {activeFilterCount}
                </span>
              )}
            </Button>

            <select
              aria-label={t("shareManagementUi.sort")}
              value={`${sort}:${order}`}
              onChange={(event) => {
                const [field, direction] = event.target.value.split(":");
                setPage(1);
                setSort(field as SortKey);
                setOrder(direction as "asc" | "desc");
              }}
              className="h-10 max-w-full cursor-pointer rounded-xl border border-app-border/70 bg-app-surface/85 px-3 text-xs font-medium text-tx-secondary transition-colors hover:border-accent-primary/35 hover:text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
            >
              <option value="updatedAt:desc">{t("shareManagementUi.updatedDesc")}</option>
              <option value="updatedAt:asc">{t("shareManagementUi.updatedAsc")}</option>
              <option value="createdAt:desc">{t("shareManagementUi.createdDesc")}</option>
              <option value="createdAt:asc">{t("shareManagementUi.createdAsc")}</option>
              <option value="expiresAt:asc">{t("shareManagementUi.expiresAsc")}</option>
              <option value="expiresAt:desc">{t("shareManagementUi.expiresDesc")}</option>
              <option value="noteTitle:asc">{t("shareManagementUi.titleAsc")}</option>
              <option value="noteTitle:desc">{t("shareManagementUi.titleDesc")}</option>
            </select>
          </div>

          {filtersOpen && (
            <div
              id={filterId}
              role="group"
              aria-label={t("shareManagementUi.filterConditions")}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setFiltersOpen(false);
                  filterButtonRef.current?.focus();
                }
              }}
              className="flex flex-wrap items-end gap-3 border-t border-app-border/70 bg-app-bg/45 p-3"
            >
              <label className="min-w-[150px] flex-1 text-xs font-medium text-tx-secondary">
                {t("shareManagementUi.permissions")}
                <select
                  aria-label={t("shareManagementUi.filterPermission")}
                  value={permission}
                  onChange={(event) => { setPage(1); setPermission(event.target.value as typeof permission); }}
                  className="mt-1.5 block h-9 w-full cursor-pointer rounded-xl border border-app-border/80 bg-app-surface px-3 text-sm text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                >
                  <option value="all">{t("shareManagementUi.allPermissions")}</option>
                  <option value="view">{t("shareManagementUi.view")}</option>
                  <option value="comment">{t("shareManagementUi.comment")}</option>
                  <option value="edit">{t("shareManagementUi.edit")}</option>
                  <option value="edit_auth">{t("shareManagementUi.edit_auth")}</option>
                </select>
              </label>
              <label className="min-w-[150px] flex-1 text-xs font-medium text-tx-secondary">
                {t("shareManagementUi.passwordProtection")}
                <select
                  aria-label={t("shareManagementUi.filterPassword")}
                  value={password}
                  onChange={(event) => { setPage(1); setPassword(event.target.value as PasswordFilter); }}
                  className="mt-1.5 block h-9 w-full cursor-pointer rounded-xl border border-app-border/80 bg-app-surface px-3 text-sm text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                >
                  <option value="all">{t("shareManagementUi.allPasswords")}</option>
                  <option value="yes">{t("shareManagementUi.passwordSet")}</option>
                  <option value="no">{t("shareManagementUi.noPassword")}</option>
                </select>
              </label>
              <Button
                size="sm"
                variant="ghost"
                className="h-9 rounded-xl px-3 text-xs"
                onClick={() => { setFiltersOpen(false); filterButtonRef.current?.focus(); }}
              >
                {t("shareManagementUi.collapseFilters")}
              </Button>
            </div>
          )}

          {hasFilters && (
            <div className="flex flex-wrap items-center gap-2 border-t border-app-border/70 bg-app-bg/25 px-3 py-2 text-xs">
              {searchDraft.trim() && (
                <button
                  type="button"
                  aria-label={t("shareManagementUi.clearSearch")}
                  onClick={() => { setSearchDraft(""); setQuery(""); setPage(1); }}
                  className="share-filter-chip"
                >
                  <span className="max-w-48 truncate">{t("shareManagementUi.searchChip", { query: searchDraft.trim() })}</span>
                  <X size={12} />
                </button>
              )}
              {status !== "all" && (
                <button
                  type="button"
                  aria-label={t("shareManagementUi.clearStatus")}
                  onClick={() => { setStatus("all"); setPage(1); }}
                  className="share-filter-chip"
                >
                  {t(`shareManagementUi.${status}`)}
                  <X size={12} />
                </button>
              )}
              {permission !== "all" && (
                <button
                  type="button"
                  aria-label={t("shareManagementUi.clearPermission")}
                  onClick={() => { setPermission("all"); setPage(1); }}
                  className="share-filter-chip"
                >
                  {t(`shareManagementUi.${permission}`)}
                  <X size={12} />
                </button>
              )}
              {password !== "all" && (
                <button
                  type="button"
                  aria-label={t("shareManagementUi.clearPassword")}
                  onClick={() => { setPassword("all"); setPage(1); }}
                  className="share-filter-chip"
                >
                  {password === "yes" ? t("shareManagementUi.passwordSet") : t("shareManagementUi.noPassword")}
                  <X size={12} />
                </button>
              )}
              <button
                type="button"
                onClick={resetFilters}
                className="h-8 rounded-xl px-2.5 text-xs font-medium text-tx-secondary transition-colors hover:bg-app-hover hover:text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
              >
                {t("shareManagementUi.clearFilters")}
              </button>
            </div>
          )}
        </motion.section>

        {/* 主内容区域 */}
        {loading ? (
          <div className="space-y-3" aria-label={t("shareManagementUi.loading")}>
            {[0, 1, 2].map((index) => (
              <div
                key={index}
                className="animate-pulse rounded-2xl border border-app-border/70 bg-app-elevated/70 p-4"
              >
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-xl bg-app-hover/80" />
                  <div className="flex-1 space-y-2">
                    <div className="h-4 w-44 rounded-md bg-app-hover/90" />
                    <div className="h-3 w-28 rounded-md bg-app-hover/65" />
                  </div>
                  <div className="h-6 w-14 rounded-full bg-app-hover/80" />
                </div>
                <div className="mt-3 flex gap-2">
                  <div className="h-6 w-16 rounded-full bg-app-hover/70" />
                  <div className="h-6 w-16 rounded-full bg-app-hover/70" />
                  <div className="h-6 w-20 rounded-full bg-app-hover/70" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <motion.div
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            className="flex min-h-64 flex-col items-center justify-center rounded-3xl border border-dashed border-rose-500/35 bg-rose-500/[0.05] px-6 py-10 text-center"
          >
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-500/12 text-rose-500">
              <AlertTriangle size={22} />
            </div>
            <p className="text-sm font-medium text-rose-700 dark:text-rose-300">{error}</p>
            <Button className="mt-4 rounded-xl" variant="outline" onClick={() => void load()}>
              <RefreshCw size={14} className="mr-1.5" />
              {t("builtinModules.retry")}
            </Button>
          </motion.div>
        ) : !data?.items?.length ? (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, ease: MOTION_EASE.enter }}
            className="flex min-h-72 flex-col items-center justify-center rounded-3xl border border-dashed border-app-border/80 bg-app-elevated/65 px-6 py-12 text-center backdrop-blur-sm"
          >
            <PlayfulSharePortal
              onBoop={() => setBoopIndex((prev) => (prev === null ? 0 : (prev + 1) % PORTAL_BOOP_LINES.length))}
            />
            <h2 className="text-base font-semibold text-tx-primary">{t("shareManagementUi.empty")}</h2>
            <p className="mt-1.5 max-w-md text-xs leading-5 text-tx-secondary">
              {boopIndex !== null
                ? t(`shareManagementUi.${PORTAL_BOOP_LINES[boopIndex]}`)
                : t("shareManagementUi.emptyDescription")}
            </p>
            {hasFilters && (
              <Button
                variant="outline"
                size="sm"
                className="mt-4 rounded-xl"
                onClick={resetFilters}
              >
                <RotateCcw size={13} className="mr-1.5" />
                {t("shareManagementUi.resetFilters")}
              </Button>
            )}
          </motion.div>
        ) : (
          <>
            {/* 宽容器桌面表格视图 */}
            <div className="share-management-table overflow-hidden rounded-2xl border border-app-border/80 bg-app-elevated/80 shadow-sm backdrop-blur-sm">
              <table className="w-full table-fixed text-left text-sm" aria-label={t("shareManagementUi.links")}>
                <colgroup>
                  <col />
                  <col className="w-24" />
                  <col className="w-40" />
                  <col className="w-28" />
                  <col className="w-32" />
                  <col className="w-32" />
                </colgroup>
                <thead className="border-b border-app-border/75 bg-app-bg/50 text-xs text-tx-secondary">
                  <tr>
                    <th className="px-4 py-3 font-medium">{t("shareManagementUi.content")}</th>
                    <th className="px-2 py-3 font-medium">{t("shareManagementUi.status")}</th>
                    <th className="px-3 py-3 font-medium">{t("shareManagementUi.permissionProtection")}</th>
                    <th className="px-2 py-3 font-medium">{t("shareManagementUi.access")}</th>
                    <th className="px-3 py-3 font-medium">{t("shareManagementUi.expires")}</th>
                    <th className="px-4 py-3 text-right font-medium">{t("shareManagementUi.actions")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-app-border/65">
                  {data.items.map((item, index) => {
                    const palette = pickSharePalette(item.id);
                    const locationLabel = `${item.workspaceName || t("shareManagementUi.personal")}${item.notebookName ? ` / ${item.notebookName}` : ""}`;
                    const viewPercent = item.maxViews && item.maxViews > 0
                      ? Math.min(100, Math.round((item.viewCount / item.maxViews) * 100))
                      : null;

                    return (
                      <motion.tr
                        key={item.id}
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.22, delay: staggerDelay(index), ease: MOTION_EASE.enter }}
                        className="group h-[74px] transition-colors hover:bg-app-hover/45"
                      >
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-3 min-w-0">
                            <span
                              className={cn(
                                "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-transform duration-200 group-hover:-rotate-6 group-hover:scale-105",
                                palette.wellClass,
                              )}
                            >
                              {renderShareIcon(item)}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <button
                                  title={item.noteTitle || t("shareManagementUi.noteDeleted")}
                                  className="block min-w-0 truncate rounded text-left font-semibold text-tx-primary transition-colors hover:text-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                                  onClick={() => void openNote(item)}
                                >
                                  {item.noteTitle || t("shareManagementUi.noteDeleted")}
                                </button>
                                <DirectoryLinkTag item={item} />
                              </div>
                              <p
                                className="mt-0.5 flex items-center gap-1 truncate text-xs text-tx-tertiary"
                                title={locationLabel}
                              >
                                <Folder size={11} className="shrink-0 opacity-70" />
                                <span className="truncate">{locationLabel}</span>
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-2 py-2.5">
                          <StatusBadge status={item.effectiveStatus} />
                          {(item.noteMissing || item.noteIsTrashed) && (
                            <p className="mt-1 text-[11px] font-medium text-accent-danger">
                              {item.noteMissing ? t("shareManagementUi.noteMissing") : t("shareManagementUi.trashed")}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <p className="truncate text-xs font-medium text-tx-secondary">
                            {t(`shareManagementUi.${item.permission}`)}
                          </p>
                          <p className={cn(
                            "mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]",
                            item.hasPassword
                              ? "bg-amber-500/12 font-medium text-amber-700 dark:bg-amber-400/15 dark:text-amber-300"
                              : "bg-app-hover/80 text-tx-tertiary",
                          )}>
                            {item.hasPassword && <KeyRound size={11} />}
                            {shareProtectionLabel(t, item)}
                          </p>
                        </td>
                        <td className="px-2 py-2.5 text-xs tabular-nums text-tx-secondary">
                          <div className="font-medium">{localizedUsage(t, item) ?? t("shareManagementUi.notCounted")}</div>
                          {viewPercent !== null && (
                            <div className="mt-1.5 h-1.5 w-16 overflow-hidden rounded-full bg-app-hover">
                              <div
                                className={cn("h-full rounded-full transition-all duration-300", palette.progressFill)}
                                style={{ width: `${viewPercent}%` }}
                              />
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-xs tabular-nums text-tx-secondary">
                          <span className="inline-flex items-center gap-1">
                            <Clock size={12} className="text-tx-tertiary" />
                            <time dateTime={item.expiresAt || undefined}>{localizedDate(t, i18n.resolvedLanguage, item.expiresAt)}</time>
                          </span>
                        </td>
                        <td className="px-4 py-2.5">{renderActions(item)}</td>
                      </motion.tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* 灵动卡片视图（标准侧边栏展开 / 紧凑容器） */}
            <div className="share-management-cards space-y-3">
              {data.items.map((item, index) => {
                const palette = pickSharePalette(item.id);
                const locationLabel = `${item.workspaceName || t("shareManagementUi.personal")}${item.notebookName ? ` / ${item.notebookName}` : ""}`;
                const viewPercent = item.maxViews && item.maxViews > 0
                  ? Math.min(100, Math.round((item.viewCount / item.maxViews) * 100))
                  : null;

                return (
                  <motion.article
                    key={item.id}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.24, delay: staggerDelay(index), ease: MOTION_EASE.enter }}
                    className="group relative overflow-hidden rounded-2xl border border-app-border/80 bg-app-elevated/85 p-4 shadow-xs backdrop-blur-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-accent-primary/35 hover:shadow-md"
                  >
                    {/* 顶部彩色微光边条 */}
                    <div
                      aria-hidden="true"
                      className={cn(
                        "pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r opacity-0 transition-opacity duration-200 group-hover:opacity-100",
                        palette.accentBar,
                      )}
                    />

                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-3">
                        <span
                          className={cn(
                            "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-transform duration-200 group-hover:-rotate-6 group-hover:scale-105",
                            palette.wellClass,
                          )}
                        >
                          {renderShareIcon(item)}
                        </span>
                        <div className="min-w-0">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <button
                              title={item.noteTitle || t("shareManagementUi.noteDeleted")}
                              className="block max-w-full truncate rounded text-left text-[15px] font-semibold text-tx-primary transition-colors hover:text-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                              onClick={() => void openNote(item)}
                            >
                              {item.noteTitle || t("shareManagementUi.noteDeleted")}
                            </button>
                            <DirectoryLinkTag item={item} />
                          </div>
                          <p className="mt-1 flex items-center gap-1 truncate text-xs text-tx-tertiary">
                            <Folder size={12} className="shrink-0 opacity-75" />
                            <span className="truncate">{locationLabel}</span>
                          </p>
                        </div>
                      </div>
                      <StatusBadge status={item.effectiveStatus} />
                    </div>

                    {/* 信息胶囊行 */}
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                      <span className="inline-flex items-center gap-1 rounded-full bg-app-hover/80 px-2.5 py-1 font-medium text-tx-secondary">
                        <ShieldCheck size={12} className="text-sky-500 dark:text-sky-400" />
                        {t(`shareManagementUi.${item.permission}`)}
                      </span>
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full px-2.5 py-1",
                          item.hasPassword
                            ? "bg-amber-500/12 font-medium text-amber-700 dark:bg-amber-400/15 dark:text-amber-300"
                            : "bg-app-hover/70 text-tx-tertiary",
                        )}
                      >
                        {item.hasPassword && <KeyRound size={12} />}
                        {shareProtectionLabel(t, item)}
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-app-hover/70 px-2.5 py-1 text-tx-secondary tabular-nums">
                        <Eye size={12} className="text-tx-tertiary" />
                        <span>{isNotebookInvite(item) ? localizedUsage(t, item) : t("shareManagementUi.usage", { usage: localizedUsage(t, item) ?? t("shareManagementUi.notCounted") })}</span>
                        {viewPercent !== null && (
                          <span className="ml-0.5 inline-block h-1.5 w-10 overflow-hidden rounded-full bg-app-border/70">
                            <span
                              className={cn("block h-full rounded-full", palette.progressFill)}
                              style={{ width: `${viewPercent}%` }}
                            />
                          </span>
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-app-hover/60 px-2.5 py-1 text-tx-tertiary tabular-nums">
                        <Clock size={12} />
                        {t("shareManagementUi.expiry", { date: localizedDate(t, i18n.resolvedLanguage, item.expiresAt) })}
                      </span>
                    </div>

                    {(item.noteMissing || item.noteIsTrashed) && (
                      <p className="mt-2.5 rounded-xl bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-accent-danger">
                        {item.noteMissing ? t("shareManagementUi.missingDescription") : t("shareManagementUi.trashDescription")}
                      </p>
                    )}

                    {/* 卡片底栏：链接标识 + 快捷操作 */}
                    <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-app-border/60 pt-3">
                      <code
                        title={item.shareToken}
                        className="inline-flex items-center gap-1 rounded-lg bg-app-bg/75 px-2 py-1 font-mono text-[11px] text-tx-tertiary"
                      >
                        <Link2 size={11} className="opacity-75" />
                        {compactShareToken(item.shareToken)}
                      </code>
                      {renderActions(item)}
                    </div>
                  </motion.article>
                );
              })}
            </div>
          </>
        )}

        {!loading && !error && (data?.total || 0) > 0 && (
          <footer className="flex flex-col gap-2 rounded-2xl border border-app-border/60 bg-app-elevated/55 px-4 py-2.5 text-xs text-tx-secondary sm:flex-row sm:items-center sm:justify-between">
            <span className="tabular-nums">
              {t("shareManagementUi.total", { count: data?.total || 0 })}{pageCount > 1 && t("shareManagementUi.page", { page, pageCount })}
            </span>
            {pageCount > 1 && (
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 rounded-xl px-3 text-xs"
                  disabled={page <= 1}
                  onClick={() => setPage((value) => Math.max(1, value - 1))}
                >
                  {t("shareManagementUi.previous")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 rounded-xl px-3 text-xs"
                  disabled={page >= pageCount}
                  onClick={() => setPage((value) => Math.min(pageCount, value + 1))}
                >
                  {t("shareManagementUi.next")}
                </Button>
              </div>
            )}
          </footer>
        )}
      </div>

      {editing?.resourceType === "notebook" && editing.notebookId && (
        <NotebookShareDialog
          notebook={{ id: editing.notebookId, name: editing.noteTitle || "", workspaceId: editing.workspaceId }}
          onClose={() => { setEditing(null); void load(true); }}
        />
      )}
      {editing && editing.resourceType !== "notebook" && (
        <ShareModal
          resourceType={editing.resourceType === "mindmap" ? "mindmap" : "note"}
          noteId={(editing.resourceType === "mindmap" ? editing.mindmapId : editing.noteId) || ""}
          noteTitle={editing.noteTitle || (editing.resourceType === "mindmap" ? t("shareManagementUi.mapDeleted") : t("shareManagementUi.noteDeleted"))}
          initialShareId={editing.id}
          onClose={() => { setEditing(null); void load(true); }}
        />
      )}
      {folderUnlockDialog}
    </div>
  );
}
