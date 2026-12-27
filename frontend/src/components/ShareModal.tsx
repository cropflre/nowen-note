import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle, Check, ChevronDown, Copy, ExternalLink, Eye, EyeOff, KeyRound, Link2, Loader2,
  Pencil, Power, PowerOff, RefreshCw, RotateCcw, Settings2, Shield, Trash2, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { confirm } from "@/components/ui/confirm";
import { api } from "@/lib/api";
import {
  formatAppDateTime,
  localDateTimeInputToUtcIso,
  utcSqlToLocalDateTimeInput,
} from "@/lib/dateTime";
import { copyText } from "@/lib/clipboard";
import { resolveNoteViewer } from "@/lib/noteViewer";
import { ShareCopySession, formatShareWithPassword } from "@/lib/shareCopySession";
import {
  buildPublicWebUrl,
  resolvePublicWebOrigin,
} from "@/lib/publicWebOrigin";
import { toast } from "@/lib/toast";
import type { Share, SharePermission } from "@/types";
import { cn } from "@/lib/utils";
import { useFolderUnlock } from "@/hooks/useFolderUnlock";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { useSiteSettings } from "@/hooks/useSiteSettings";
import "@/components/permission-dialog-playful.css";

interface ShareModalProps {
  noteId: string;
  noteTitle: string;
  resourceType?: "note" | "mindmap";
  initialShareId?: string;
  onClose: () => void;
}

// Below the `sm` breakpoint the per-share actions collapse into square 36px icon buttons
// (index.css already enforces a 36px minimum touch target on small screens).
const ACTION_BUTTON = "max-sm:h-9 max-sm:w-9 max-sm:px-0";

function toLocalDateTime(value: string | null | undefined): string {
  return utcSqlToLocalDateTimeInput(value);
}

export default function ShareModal({ noteId, noteTitle, resourceType = "note", initialShareId, onClose }: ShareModalProps) {
  const { t, i18n } = useTranslation();
  const permissionLabel = (value: string) => value === "comment" ? t("shareUi.canComment") : value === "edit" ? t("shareUi.guestCanEdit") : value === "edit_auth" ? t("shareUi.signedInCanEdit") : t("shareUi.viewOnly");
  const { siteConfig, updatePublicWebOrigin } = useSiteSettings();
  const [shares, setShares] = useState<Share[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const { withFolderUnlock, folderUnlockDialog } = useFolderUnlock(t("shareManagementUi.unlockHint"));
  const [copied, setCopied] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [permission, setPermission] = useState<SharePermission>("view");
  const [guestsCanEdit, setGuestsCanEdit] = useState(true);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [expiresAt, setExpiresAt] = useState("");
  const [maxViews, setMaxViews] = useState("");
  const [canManagePublicOrigin, setCanManagePublicOrigin] = useState(false);
  const [originDraft, setOriginDraft] = useState(siteConfig.publicWebOrigin);
  const [originSaving, setOriginSaving] = useState(false);
  // Narrow screens only: collapsed summary of the public-origin panel and the optional form fields.
  const [originOpen, setOriginOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const optionsOpen = Boolean(editingId) || moreOpen;
  const originPanelId = useId();
  const optionsId = useId();
  const modalRef = useRef<HTMLDivElement>(null);
  const initialShareAppliedRef = useRef<string | null>(null);
  const copySessionRef = useRef(new ShareCopySession());

  // Never persist plaintext share passwords in storage or across dialogs/notes.
  useEffect(() => () => copySessionRef.current.clear(), []);
  useEffect(() => { copySessionRef.current.clear(); }, [noteId]);

  const publicOrigin = resolvePublicWebOrigin({
    runtimeOrigin: siteConfig.publicWebOrigin,
    runtimeSource: siteConfig.publicWebOriginSource,
  });
  const publicOriginLabel = ({
    settings: t("shareUi.sourceSettings"),
    environment: t("shareUi.sourceEnvironment"),
    build: t("shareUi.sourceBuild"),
    current: t("shareUi.sourceCurrent"),
    relative: t("shareUi.relativeAddress"),
  })[publicOrigin.source];
  const publicOriginOptions = {
    runtimeOrigin: siteConfig.publicWebOrigin,
    runtimeSource: siteConfig.publicWebOriginSource,
  };

  const loadShares = useCallback(async () => {
    setLoading(true);
    try {
      const nextShares = resourceType === "mindmap"
        ? await api.getSharesByMindMap(noteId)
        : await api.getSharesByNote(noteId);
      setShares(nextShares);
      if (initialShareId && initialShareAppliedRef.current !== initialShareId) {
        const target = nextShares.find((share) => share.id === initialShareId);
        if (target) {
          initialShareAppliedRef.current = initialShareId;
          setEditingId(target.id);
          setPermission(target.permission);
          setPassword("");
          setExpiresAt(toLocalDateTime(target.expiresAt));
          setMaxViews(target.maxViews ? String(target.maxViews) : "");
        }
      }
    } catch (error: any) {
      toast.error(error?.message || t("shareUi.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [initialShareId, noteId, resourceType]);

  useEffect(() => { initialShareAppliedRef.current = null; }, [initialShareId, noteId]);
  useEffect(() => { void loadShares(); }, [loadShares]);
  useEffect(() => {
    let cancelled = false;
    api.getMe()
      .then((user) => { if (!cancelled) setCanManagePublicOrigin(user.role === "admin"); })
      .catch(() => { if (!cancelled) setCanManagePublicOrigin(false); });
    return () => { cancelled = true; };
  }, []);
  // 演示文稿、表格和网页没有访客编辑；查不到类型时照常列出，由服务器把关。
  useEffect(() => {
    if (resourceType !== "note") return;
    let cancelled = false;
    api.getNoteSlim(noteId)
      .then((note) => { if (!cancelled) setGuestsCanEdit(!["ppt", "table", "html"].includes(resolveNoteViewer(note))); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [noteId, resourceType]);
  useEffect(() => {
    setOriginDraft(siteConfig.publicWebOrigin);
  }, [siteConfig.publicWebOrigin]);
  // 按需加载完成的第一帧就要能响应 Escape。
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  useMobileBackClose(true, onClose);

  const savePublicOrigin = async () => {
    if (originSaving) return;
    setOriginSaving(true);
    try {
      await updatePublicWebOrigin(originDraft);
      toast.success(originDraft.trim() ? t("shareUi.originSaved") : t("shareUi.originRestored"));
    } catch (error: any) {
      toast.error(error?.message || t("shareUi.originSaveFailed"));
    } finally {
      setOriginSaving(false);
    }
  };

  const resetForm = () => {
    setEditingId(null);
    setPermission("view");
    setPassword("");
    setExpiresAt("");
    setMaxViews("");
    setShowPassword(false);
    setMoreOpen(false);
  };

  const editShare = (share: Share) => {
    setEditingId(share.id);
    setPermission(share.permission);
    setPassword("");
    setExpiresAt(toLocalDateTime(share.expiresAt));
    setMaxViews(share.maxViews ? String(share.maxViews) : "");
    // On narrow screens the whole dialog scrolls and the form sits above the list; bring it back into view.
    modalRef.current?.scrollTo?.({ top: 0, behavior: "smooth" });
  };

  const submit = async () => {
    if (saving) return;
    const parsedMax = maxViews.trim() ? Number(maxViews) : null;
    if (parsedMax !== null && (!Number.isInteger(parsedMax) || parsedMax < 1)) {
      toast.error(t("shareUi.maxViewsInvalid"));
      return;
    }
    setSaving(true);
    try {
      const common = {
        permission,
        expiresAt: expiresAt ? localDateTimeInputToUtcIso(expiresAt) : null,
        maxViews: parsedMax,
      };
      if (editingId) {
        const updated = await withFolderUnlock(() => api.updateShare(editingId, {
          ...common,
          ...(password.trim() ? { password: password.trim() } : {}),
        }));
        if (password.trim()) copySessionRef.current.remember(updated, password);
        else if (!updated.hasPassword) copySessionRef.current.forget(updated.id);
        toast.success(t("shareUi.shareUpdated"));
      } else {
        const created = await withFolderUnlock(() => api.createShare({
          ...(resourceType === "mindmap" ? { mindmapId: noteId } : { noteId }),
          permission,
          password: password.trim() || undefined,
          expiresAt: common.expiresAt || undefined,
          maxViews: parsedMax || undefined,
        }));
        if (password.trim()) copySessionRef.current.remember(created, password);
        if (publicOrigin.requiresAnonymousCheck) {
          toast.warning(t("shareUi.createdVerify"));
        } else {
          toast.success(t("shareUi.created"));
        }
      }
      resetForm();
      await loadShares();
    } catch (error: any) {
      toast.error(error?.message || t("shareUi.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const shareUrl = (token: string) => buildPublicWebUrl(`/share/${token}`, publicOriginOptions);
  const copy = async (value: string, id: string) => {
    const ok = await copyText(value);
    if (!ok) {
      toast.error(t("shareUi.copyFailed"));
      return;
    }

    setCopied(id);
    window.setTimeout(() => setCopied((current) => current === id ? null : current), 1600);
    if (publicOrigin.requiresAnonymousCheck) {
      toast.warning(t("shareUi.copiedVerify"));
    } else {
      toast.success(t("shareUi.copied"));
    }
  };

  const copyWithPassword = async (share: Share) => {
    const knownPassword = copySessionRef.current.get(share);
    if (!knownPassword) {
      editShare(share);
      toast.info(t("shareUi.passwordMustReset"));
      return;
    }
    const text = formatShareWithPassword(noteTitle, shareUrl(share.shareToken), knownPassword, {
      note: t("shareUi.copyNoteLabel"),
      link: t("shareUi.copyLinkLabel"),
      password: t("shareUi.copyPasswordLabel"),
    });
    const ok = await copyText(text);
    if (!ok) { toast.error(t("shareUi.copyFailed")); return; }
    if (publicOrigin.requiresAnonymousCheck) toast.warning(t("shareUi.copiedVerify"));
    else toast.success(t("shareUi.copiedWithPassword"));
  };

  const mutate = async (action: () => Promise<unknown>, success: string): Promise<boolean> => {
    try { await withFolderUnlock(action); toast.success(success); await loadShares(); return true; }
    catch (error: unknown) { toast.error(error instanceof Error ? error.message : t("shareUi.operationFailed")); return false; }
  };

  const rotate = async (share: Share) => {
    if (!await confirm({ title: t("shareUi.rotateTitle"), description: t("shareUi.rotateWarning") })) return;
    if (await mutate(() => api.updateShare(share.id, { rotateToken: true }), t("shareUi.rotated"))) {
      copySessionRef.current.forget(share.id);
    }
  };
  const resetViews = async (share: Share) => {
    if (!await confirm({ title: t("shareUi.resetTitle"), description: t("shareUi.resetDescription") })) return;
    await mutate(() => api.updateShare(share.id, { resetViews: true }), t("shareUi.resetSuccess"));
  };
  const remove = async (share: Share) => {
    if (!await confirm({ title: t("shareUi.deleteTitle"), description: t("shareUi.deleteDescription"), danger: true })) return;
    if (await mutate(() => api.deleteShare(share.id), t("shareUi.deleted"))) {
      copySessionRef.current.forget(share.id);
    }
  };

  const riskMessage = publicOrigin.isLikelyProtectedGateway
    ? t("shareUi.gatewayRisk")
    : t("shareUi.domainRisk");

  return (
    <>
    <AnimatePresence>
      <motion.div className="nowen-perm-backdrop fixed inset-0 z-[100] flex items-end justify-center bg-black/50 backdrop-blur-sm sm:items-center sm:px-3 sm:py-5" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
        <motion.div ref={modalRef} role="dialog" aria-modal="true" className="nowen-perm-panel relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-app-border max-sm:overflow-y-auto sm:max-h-[92vh] sm:max-w-3xl sm:rounded-3xl" initial={{ y: 18, scale: .98 }} animate={{ y: 0, scale: 1 }} exit={{ y: 18, scale: .98 }}>
          <header className="nowen-perm-header flex items-center justify-between border-b border-app-border/75 px-5 py-4 max-sm:sticky max-sm:top-0 max-sm:z-10 max-sm:bg-app-surface/95 max-sm:px-4 max-sm:py-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="nowen-perm-emblem hidden h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-accent-primary/10 text-accent-primary sm:flex">
                <Link2 size={18} />
              </span>
              <div className="min-w-0"><h2 className="text-base font-semibold tracking-tight text-tx-primary">{resourceType === "mindmap" ? t("shareUi.shareMindMap") : t("shareUi.shareNote")}</h2><p className="mt-0.5 max-w-xl truncate text-xs text-tx-tertiary">{noteTitle}</p></div>
            </div>
            <button onClick={onClose} className="nowen-perm-close rounded-full p-2 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary max-sm:p-1.5" aria-label={t("shareUi.close")}><X size={17} /></button>
          </header>

          <div className={cn(
            "flex items-start gap-2.5 border-b px-5 py-3 text-xs max-sm:gap-2 max-sm:px-3 max-sm:py-1",
            publicOrigin.requiresAnonymousCheck
              ? "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300"
              : "border-app-border/75 bg-emerald-500/[0.06] text-tx-secondary",
          )}>
            {publicOrigin.requiresAnonymousCheck
              ? <AlertTriangle size={16} className="mt-0.5 shrink-0 max-sm:mt-2.5" />
              : <Shield size={16} className="mt-0.5 shrink-0 text-emerald-600 max-sm:mt-2.5" />}
            <div className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => setOriginOpen((open) => !open)}
                aria-expanded={originOpen}
                aria-controls={originPanelId}
                className="flex w-full items-center gap-1.5 text-left sm:hidden"
              >
                <span className="min-w-0 flex-1 truncate">
                  {publicOrigin.requiresAnonymousCheck ? t("shareUi.riskSummary") : t("shareUi.dedicatedOrigin")}
                </span>
                <ChevronDown size={14} className={cn("shrink-0 transition-transform", originOpen && "rotate-180")} />
              </button>
              <div id={originPanelId} className={cn("space-y-1 max-sm:pb-2", !originOpen && "max-sm:hidden")}>
                <p className={publicOrigin.requiresAnonymousCheck ? undefined : "max-sm:hidden"}>{publicOrigin.requiresAnonymousCheck ? riskMessage : t("shareUi.dedicatedOrigin")}</p>
                <p className="break-all text-[11px] opacity-80">
                  {t("shareUi.sourcePrefix")}{publicOriginLabel} · {publicOrigin.origin || t("shareUi.relativeAddress")}
                </p>
                {canManagePublicOrigin ? (
                  <div className="flex flex-col gap-1.5 pt-1 sm:flex-row">
                    <Input
                      value={originDraft}
                      onChange={(event) => setOriginDraft(event.target.value)}
                      onKeyDown={(event) => { if (event.key === "Enter") void savePublicOrigin(); }}
                      placeholder="https://note.example.com"
                      className="h-8 min-w-0 flex-1 rounded-xl bg-app-surface/90 text-xs text-tx-primary"
                      aria-label={t("shareUi.originInput")}
                    />
                    <Button size="sm" variant="outline" disabled={originSaving} onClick={savePublicOrigin} className="h-8 shrink-0 rounded-xl">
                      {originSaving && <Loader2 size={13} className="mr-1 animate-spin" />}
                      {t("shareUi.saveOrigin")}
                    </Button>
                  </div>
                ) : publicOrigin.requiresAnonymousCheck ? (
                  <p className="text-[11px] opacity-80">{t("shareUi.adminOriginHint")}</p>
                ) : null}
                {canManagePublicOrigin && (
                  <p className="text-[11px] opacity-70">{t("shareUi.originResetHint")}</p>
                )}
              </div>
            </div>
          </div>

          <div className="grid min-h-0 flex-1 max-sm:flex-none lg:grid-cols-[300px_1fr]">
            <section className="border-b border-app-border/75 bg-app-hover/20 p-5 max-sm:p-3.5 lg:border-b-0 lg:border-r">
              <div className="mb-4 flex items-center gap-2 max-sm:mb-2"><span className="flex h-7 w-7 items-center justify-center rounded-xl bg-accent-primary/10 text-accent-primary"><Settings2 size={14} /></span><h3 className="text-sm font-semibold text-tx-primary">{editingId ? t("shareUi.editShareSettings") : t("shareUi.createNewShare")}</h3></div>
              <div className="space-y-3 max-sm:space-y-2">
                <label className="block space-y-1"><span className="text-xs font-medium text-tx-secondary">{t("shareUi.permission")}</span><select className="h-10 w-full rounded-xl border border-app-border/85 bg-app-bg px-3 text-sm outline-none transition-all focus:border-accent-primary focus:ring-2 focus:ring-accent-primary/20 max-sm:h-9" value={permission} onChange={(event) => setPermission(event.target.value as SharePermission)}><option value="view">{t("shareUi.viewOnly")}</option><option value="comment">{t("shareUi.viewAndComment")}</option>{guestsCanEdit && <option value="edit">{t("shareUi.guestCanEdit")}</option>}{guestsCanEdit && <option value="edit_auth">{t("shareUi.signedInCanEdit")}</option>}</select>{!guestsCanEdit && <span className="block text-[11px] text-tx-tertiary">{t("shareUi.editUnsupported")}</span>}</label>
                {!editingId && (
                  <button
                    type="button"
                    onClick={() => setMoreOpen((open) => !open)}
                    aria-expanded={moreOpen}
                    aria-controls={optionsId}
                    className="flex w-full items-center justify-between gap-2 text-xs text-tx-secondary hover:text-tx-primary sm:hidden"
                  >
                    <span className="min-w-0 truncate">{t("shareUi.moreOptions")}</span>
                    <ChevronDown size={14} className={cn("shrink-0 transition-transform", moreOpen && "rotate-180")} />
                  </button>
                )}
                <div id={optionsId} className={cn("space-y-3 max-sm:space-y-2", !optionsOpen && "max-sm:hidden")}>
                  <label className="block space-y-1"><span className="text-xs font-medium text-tx-secondary">{t("shareUi.accessPassword")}</span><div className="relative"><Input type={showPassword ? "text" : "password"} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={editingId ? t("shareUi.passwordUnchanged") : t("shareUi.passwordMin")} className="rounded-xl pr-10" /><button type="button" onClick={() => setShowPassword((value) => !value)} className="absolute right-2.5 top-2.5 text-tx-tertiary hover:text-tx-primary">{showPassword ? <EyeOff size={16} /> : <Eye size={16} />}</button></div></label>
                  <label className="block space-y-1"><span className="text-xs font-medium text-tx-secondary">{t("shareUi.expiresAt")}</span><Input type="datetime-local" value={expiresAt} onChange={(event) => setExpiresAt(event.target.value)} className="rounded-xl" /></label>
                  <label className="block space-y-1"><span className="text-xs font-medium text-tx-secondary">{t("shareUi.maxSessions")}</span><Input type="number" min={1} value={maxViews} onChange={(event) => setMaxViews(event.target.value)} placeholder={t("shareUi.refreshNote")} className="rounded-xl" /></label>
                </div>
                <div className="flex gap-2 pt-1"><Button onClick={submit} disabled={saving} className="nowen-perm-pill flex-1 rounded-full bg-accent-primary text-white shadow-sm hover:bg-accent-primary/90">{saving ? <Loader2 size={15} className="mr-1 animate-spin" /> : <Link2 size={15} className="nowen-perm-tilt mr-1" />}{editingId ? t("shareUi.saveSettings") : t("shareUi.createLink")}</Button>{editingId && <Button variant="outline" className="nowen-perm-pill rounded-full" onClick={resetForm}>{t("shareUi.cancel")}</Button>}</div>
              </div>
            </section>

            <section className="min-h-0 overflow-y-auto p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] max-sm:p-3.5 sm:pb-5">
              <div className="mb-3 flex items-center justify-between max-sm:mb-2">
                <div className="flex items-center gap-1.5">
                  <h3 className="text-sm font-semibold text-tx-primary">{t("shareUi.existingShares")}</h3>
                  {shares.length > 0 && (
                    <span key={shares.length} className="nowen-perm-badge rounded-full bg-accent-primary/10 px-1.5 font-mono text-[11px] tabular-nums text-accent-primary">{shares.length}</span>
                  )}
                </div>
                <Button variant="ghost" size="sm" className="nowen-perm-pill rounded-full" onClick={loadShares}><RefreshCw size={14} className="nowen-perm-tilt" /></Button>
              </div>
              {loading ? <div className="flex justify-center py-16"><Loader2 className="animate-spin text-accent-primary" /></div> : shares.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-app-border/80 bg-app-hover/20 px-4 py-10 text-center max-sm:py-7">
                  <svg aria-hidden="true" width="104" height="56" viewBox="0 0 104 56" className="text-accent-primary">
                    <ellipse cx="52" cy="50" rx="34" ry="3" fill="currentColor" opacity="0.08" />
                    <g className="nowen-perm-scene-bob">
                      <path d="M26 30 L74 16 L58 40 L49 31 Z" fill="currentColor" opacity="0.14" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                      <path d="M49 31 L74 16" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.65" />
                    </g>
                    <path className="nowen-perm-scene-star" d="M84 11l1.4 3 3 1.4-3 1.4-1.4 3-1.4-3-3-1.4 3-1.4z" fill="currentColor" />
                    <path className="nowen-perm-scene-star nowen-perm-scene-star--late" d="M18 16l1 2 2 1-2 1-1 2-1-2-2-1 2-1z" fill="currentColor" />
                  </svg>
                  <p className="mt-2 text-sm text-tx-secondary">{t("shareUi.noShares")}</p>
                </div>
              ) : <div className="space-y-3 max-sm:space-y-2">{shares.map((share, index) => {
                const active = Boolean(share.isActive);
                const url = shareUrl(share.shareToken);
                const toggleLabel = active ? t("shareUi.disable") : t("shareUi.enable");
                const copyPasswordLabel = copySessionRef.current.get(share) ? t("shareUi.copyWithPassword") : t("shareUi.resetPasswordToCopy");
                return <article key={share.id} style={{ animationDelay: `${Math.min(index, 8) * 35}ms` }} className={cn("nowen-perm-row nowen-perm-card rounded-2xl border border-app-border/80 bg-app-hover/20 p-3.5 max-sm:p-2.5", !active && "opacity-60")}>
                  <div className="flex items-start justify-between gap-3 max-sm:gap-2"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="text-sm font-semibold text-tx-primary">{permissionLabel(share.permission)}</span><span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium", active ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300" : "bg-app-hover text-tx-tertiary")}>{active && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" aria-hidden="true" />}{active ? t("shareUi.active") : t("shareUi.inactive")}</span>{share.hasPassword && <span className="rounded-full bg-amber-500/12 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-300">{t("shareUi.password")}</span>}</div><p className="mt-1 truncate font-mono text-xs text-tx-tertiary max-sm:mt-0.5">{url}</p><p className="mt-1 text-[11px] tabular-nums text-tx-tertiary max-sm:mt-0.5">{t("shareUi.viewSessions", { total: share.viewCount || 0 })}{share.maxViews ? ` / ${share.maxViews}` : ""}{share.expiresAt ? t("shareUi.expiresOn", { date: formatAppDateTime(share.expiresAt, undefined, undefined, i18n.language) }) : ""}</p></div><Shield size={16} className="nowen-perm-tilt shrink-0 text-accent-primary/70 max-sm:hidden" /></div>
                  <div className="mt-3 flex flex-wrap gap-1.5 max-sm:mt-2 max-sm:gap-1">
                    <Button size="sm" variant="outline" className={cn("nowen-perm-pill rounded-full", copied === share.id && "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300", ACTION_BUTTON)} aria-label={t("shareUi.copy")} title={t("shareUi.copy")} onClick={() => copy(url, share.id)}>
                      {copied === share.id ? <Check size={13} className="nowen-perm-badge" /> : <Copy size={13} />}
                      <span className="ml-1 max-sm:hidden">{t("shareUi.copy")}</span>
                    </Button>
                    {share.hasPassword && (
                      <Button size="sm" variant="outline" className={`nowen-perm-pill rounded-full ${ACTION_BUTTON}`} aria-label={copyPasswordLabel} onClick={() => void copyWithPassword(share)} title={copySessionRef.current.get(share) ? t("shareUi.copyWithPasswordHint") : t("shareUi.passwordMustReset")}>
                        <Copy size={13} className="max-sm:hidden" />
                        <KeyRound size={13} className="sm:hidden" />
                        <span className="ml-1 max-sm:hidden">{copyPasswordLabel}</span>
                      </Button>
                    )}
                    <Button size="sm" variant="outline" className={`nowen-perm-pill rounded-full ${ACTION_BUTTON}`} aria-label={t("shareUi.openLink")} title={t("shareUi.openLink")} onClick={() => window.open(url, "_blank", "noopener,noreferrer")}><ExternalLink size={13} /></Button>
                    <Button size="sm" variant="outline" className={`nowen-perm-pill rounded-full ${ACTION_BUTTON}`} aria-label={t("shareUi.edit")} title={t("shareUi.edit")} onClick={() => editShare(share)}>
                      <Pencil size={13} className="mr-1 max-sm:mr-0" />
                      <span className="max-sm:hidden">{t("shareUi.edit")}</span>
                    </Button>
                    <Button size="sm" variant="outline" className={`nowen-perm-pill rounded-full ${ACTION_BUTTON}`} aria-label={t("shareUi.reset")} title={t("shareUi.reset")} onClick={() => resetViews(share)}>
                      <RotateCcw size={13} className="mr-1 max-sm:mr-0" />
                      <span className="max-sm:hidden">{t("shareUi.reset")}</span>
                    </Button>
                    <Button size="sm" variant="outline" className={`nowen-perm-pill rounded-full ${ACTION_BUTTON}`} aria-label={t("shareUi.replaceLink")} title={t("shareUi.replaceLink")} onClick={() => rotate(share)}>
                      <RefreshCw size={13} className="mr-1 max-sm:mr-0" />
                      <span className="max-sm:hidden">{t("shareUi.replaceLink")}</span>
                    </Button>
                    <Button size="sm" variant="outline" className={`nowen-perm-pill rounded-full ${ACTION_BUTTON}`} aria-label={toggleLabel} title={toggleLabel} onClick={() => mutate(() => api.updateShare(share.id, { isActive: active ? 0 : 1 }), active ? t("shareUi.disabledMessage") : t("shareUi.enabledMessage"))}>
                      {active ? <PowerOff size={13} className="sm:hidden" /> : <Power size={13} className="sm:hidden" />}
                      <span className="max-sm:hidden">{toggleLabel}</span>
                    </Button>
                    <Button size="sm" variant="outline" className={`nowen-perm-pill rounded-full text-red-500 max-sm:ml-auto ${ACTION_BUTTON}`} aria-label={t("shareUi.delete")} title={t("shareUi.delete")} onClick={() => remove(share)}><Trash2 size={13} /></Button>
                  </div>
                </article>;
              })}</div>}
            </section>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
    {folderUnlockDialog}
    </>
  );
}
