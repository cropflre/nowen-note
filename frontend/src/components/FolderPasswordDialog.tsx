import { useEffect, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Eye, EyeOff, KeyRound, Loader2, X } from "lucide-react";

import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import "@/components/center-playful.css";

export default function FolderPasswordDialog({
  node,
  mode,
  unlockHint,
  onClose,
  onUnlocked,
  onChanged,
}: {
  node: Pick<KnowledgeTreeNode, "id" | "title" | "isPasswordProtected">;
  mode: "unlock" | "manage";
  /** 解锁时标题下方的说明；解锁后还会接着做别的事时，用它讲清楚。 */
  unlockHint?: string;
  onClose: () => void;
  onUnlocked: (nodeId: string, unlockToken: string) => void;
  onChanged: (nodeId: string, isPasswordProtected: boolean) => void;
}) {
  const { t } = useTranslation();
  const protectedFolder = node.isPasswordProtected === 1;
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [shakeTick, setShakeTick] = useState(0);
  useEffect(() => {
    if (error) setShakeTick((n) => n + 1);
  }, [error]);

  // 密码框会叠在分享等弹窗上，Escape 和手机返回键只关掉它自己。
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (!saving) onClose();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [onClose, saving]);
  useMobileBackClose(true, () => { if (!saving) onClose(); });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setError("");
    if (mode === "manage" && newPassword !== confirmPassword) {
      setError(t("securitySettings.passwordMismatch"));
      return;
    }
    if (mode === "manage" && (newPassword.length < 4 || newPassword.length > 64 || !newPassword.trim())) {
      setError(t("securitySettings.folderPassword.length"));
      return;
    }
    setSaving(true);
    try {
      if (mode === "unlock") {
        const result = await knowledgeTreeApi.unlockFolder(node.id, currentPassword);
        onUnlocked(node.id, result.unlockToken);
      } else {
        await knowledgeTreeApi.setFolderPassword(node.id, {
          currentPassword: protectedFolder ? currentPassword : undefined,
          newPassword,
        });
        onChanged(node.id, true);
      }
      onClose();
    } catch (requestError: any) {
      setError(requestError?.message || (mode === "unlock" ? t("securitySettings.folderPassword.unlockFailed") : t("securitySettings.folderPassword.saveFailed")));
    } finally {
      setSaving(false);
    }
  };

  const removePassword = async () => {
    if (saving || !protectedFolder || !currentPassword) return;
    if (!window.confirm(t("securitySettings.folderPassword.removeConfirm"))) return;
    setSaving(true);
    setError("");
    try {
      await knowledgeTreeApi.removeFolderPassword(node.id, currentPassword);
      onChanged(node.id, false);
      onClose();
    } catch (requestError: any) {
      setError(requestError?.message || t("securitySettings.folderPassword.removeFailed"));
    } finally {
      setSaving(false);
    }
  };

  const title = mode === "unlock"
    ? t("securitySettings.folderPassword.unlockTitle", { title: node.title })
    : protectedFolder ? t("securitySettings.folderPassword.changeTitle") : t("securitySettings.folderPassword.setTitle");
  const passwordType = showPassword ? "text" : "password";

  const dialog = (
    <div className="fixed inset-0 z-[260] flex items-end justify-center bg-black/45 backdrop-blur-sm sm:items-center sm:p-4">
      <button type="button" className="absolute inset-0" onClick={saving ? undefined : onClose} aria-label={t("common.close")} />
      <form
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-password-dialog-title"
        className="nowen-center-surface relative w-full overflow-hidden rounded-t-3xl border border-app-border shadow-dialog sm:max-w-[400px] sm:rounded-3xl"
      >
        <div className="flex items-start gap-3 border-b border-app-border/75 px-5 py-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-accent-primary/10 text-accent-primary">
            <KeyRound size={19} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="folder-password-dialog-title" className="truncate text-sm font-semibold text-tx-primary">{title}</h2>
            <p className="mt-1 text-xs leading-5 text-tx-tertiary">
              {mode === "unlock"
                ? (unlockHint ?? t("securitySettings.folderPassword.unlockHint"))
                : protectedFolder ? t("securitySettings.folderPassword.changeHint") : t("securitySettings.folderPassword.setHint")}
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={saving} className="rounded-full p-1.5 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary disabled:opacity-40" aria-label={t("common.close")}>
            <X size={16} />
          </button>
        </div>

        <div className={`space-y-3 px-5 py-4 ${shakeTick > 0 && error ? "nowen-center-shake" : ""}`}>
          {(mode === "unlock" || protectedFolder) && (
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-tx-secondary">{mode === "unlock" ? t("securitySettings.folderPassword.password") : t("securitySettings.currentPassword")}</span>
              <div className="relative">
                <input
                  autoFocus
                  type={passwordType}
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  autoComplete="current-password"
                  maxLength={64}
                  className="h-10 w-full rounded-xl border border-app-border bg-app-bg px-3.5 pr-10 text-sm text-tx-primary outline-none transition-colors focus:border-accent-primary focus:ring-2 focus:ring-accent-primary/15"
                />
                <button type="button" onClick={() => setShowPassword((value) => !value)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-tx-tertiary hover:bg-app-hover" aria-label={showPassword ? t("securitySettings.folderPassword.hidePassword") : t("securitySettings.folderPassword.showPassword")}>
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </label>
          )}
          {mode === "manage" && (
            <>
              <div className="flex gap-2.5 rounded-2xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-amber-700 dark:text-amber-300">
                <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                <p className="text-xs leading-5">
                  {t("securitySettings.folderPassword.warning")}
                </p>
              </div>
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-tx-secondary">{protectedFolder ? t("securitySettings.folderPassword.newPassword") : t("securitySettings.folderPassword.password")}</span>
                <input
                  autoFocus={!protectedFolder}
                  type={passwordType}
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  autoComplete="new-password"
                  maxLength={64}
                  placeholder={t("securitySettings.folderPassword.placeholder")}
                  className="h-10 w-full rounded-xl border border-app-border bg-app-bg px-3.5 text-sm text-tx-primary outline-none transition-colors focus:border-accent-primary focus:ring-2 focus:ring-accent-primary/15"
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-tx-secondary">{t("securitySettings.confirmPassword")}</span>
                <input
                  type={passwordType}
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  autoComplete="new-password"
                  maxLength={64}
                  className="h-10 w-full rounded-xl border border-app-border bg-app-bg px-3.5 text-sm text-tx-primary outline-none transition-colors focus:border-accent-primary focus:ring-2 focus:ring-accent-primary/15"
                />
              </label>
              <label className="flex cursor-pointer items-start gap-2 rounded-xl px-1 py-1 text-xs leading-5 text-tx-secondary">
                <input
                  type="checkbox"
                  checked={acknowledged}
                  onChange={(event) => setAcknowledged(event.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-accent-primary"
                />
                <span>{t("securitySettings.folderPassword.acknowledge")}</span>
              </label>
            </>
          )}
          {error && <p className="rounded-xl border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-500">{error}</p>}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-app-border/75 bg-app-hover/20 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-3">
          <div>
            {mode === "manage" && protectedFolder && (
              <button
                type="button"
                onClick={() => void removePassword()}
                disabled={saving || !currentPassword}
                className="nowen-press rounded-full px-3 py-1.5 text-xs text-red-500 hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t("securitySettings.folderPassword.remove")}
              </button>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} disabled={saving} className="nowen-press rounded-full border border-app-border px-4 py-1.5 text-xs text-tx-secondary hover:bg-app-hover disabled:opacity-40">{t("common.cancel")}</button>
            <button
              type="submit"
              disabled={saving || (mode === "unlock" ? !currentPassword : !acknowledged || !newPassword || !confirmPassword || (protectedFolder && !currentPassword))}
              className="nowen-press flex min-w-20 items-center justify-center gap-1.5 rounded-full bg-accent-primary px-4 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-accent-primary/90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {saving && <Loader2 size={13} className="animate-spin" />}
              {mode === "unlock" ? t("securitySettings.folderPassword.unlock") : t("common.save")}
            </button>
          </div>
        </div>
      </form>
    </div>
  );

  return typeof document === "undefined" ? dialog : createPortal(dialog, document.body);
}
