import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, Loader2 } from "lucide-react";
import { needsSharePassword, type GuestSaveProblem } from "@/components/share/useGuestNoteEditing";

/** 别人改过同一处，或笔记换了格式：原样再发也存不上，只能载入最新内容。 */
function isOutdated(code: string | undefined): boolean {
  return code === "VERSION_CONFLICT" || code === "SHARE_PAGE_OUTDATED";
}

interface GuestSaveNoticeProps {
  problem: GuestSaveProblem;
  /** 服务器给的说明，已换成当前语言。 */
  reason: string;
  mindMap: boolean;
  busy: boolean;
  signInUrl: string;
  onRetry: () => void;
  onCopy: () => void;
  onLoadLatest: () => void;
  /** 验证失败时抛出原因。 */
  onPassword: (password: string) => Promise<void>;
  describeError: (message: string) => string;
}

const BUTTON = "rounded-lg border border-rose-500/30 px-2.5 py-1 font-medium transition-colors hover:bg-rose-500/10 disabled:opacity-50";

/** 访客写的内容没存上：说清楚原因，给出能做的事。 */
export default function GuestSaveNotice({
  problem, reason, mindMap, busy, signInUrl, onRetry, onCopy, onLoadLatest, onPassword, describeError,
}: GuestSaveNoticeProps) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [verifying, setVerifying] = useState(false);
  const { code } = problem;
  const askPassword = needsSharePassword(code);
  const outdated = isOutdated(code);
  const needsLogin = code === "LOGIN_REQUIRED";

  const submitPassword = async (event: FormEvent) => {
    event.preventDefault();
    if (!password.trim() || verifying) return;
    setVerifying(true);
    setPasswordError("");
    try {
      await onPassword(password.trim());
      setPassword("");
    } catch (cause) {
      setPasswordError(describeError((cause as Error | null)?.message || "sharedReader.verifyFailed"));
    } finally {
      setVerifying(false);
    }
  };

  const message = problem.temporary ? t("sharedReader.saveRetrying")
    : askPassword ? t("sharedReader.passwordExpired")
    : needsLogin ? t("sharedReader.loginExpired")
    : code === "NOTE_LOCKED" ? t("sharedReader.noteLockedDuringEdit")
    : outdated ? t(mindMap ? "sharedReader.mapConflict" : "sharedReader.versionConflict")
    : t("sharedReader.saveRefused", { reason });

  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-700 ring-1 ring-inset ring-rose-500/20 dark:text-rose-200"
    >
      <AlertCircle size={14} className="shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-56">
        <p>{message}</p>
        {passwordError && <p className="mt-1">{passwordError}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {askPassword && (
          <form onSubmit={submitPassword} className="flex items-center gap-2">
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={t("sharedReader.passwordPlaceholder")}
              aria-label={t("sharedReader.passwordPlaceholder")}
              autoComplete="off"
              className="h-8 w-36 rounded-lg border border-rose-500/30 bg-white/80 px-2 text-zinc-800 focus:outline-none focus:ring-2 focus:ring-rose-500/30 dark:bg-zinc-950/55 dark:text-zinc-200"
            />
            <button type="submit" disabled={!password.trim() || verifying} className={BUTTON}>
              {verifying ? <Loader2 size={13} className="animate-spin" /> : t("sharedReader.confirmAccess")}
            </button>
          </form>
        )}
        {needsLogin && (
          <a href={signInUrl} target="_blank" rel="noopener" className={BUTTON}>{t("sharedReader.signIn")}</a>
        )}
        {!askPassword && !outdated && (
          <button type="button" onClick={onRetry} disabled={busy} className={BUTTON}>{t("sharedReader.retry")}</button>
        )}
        {!mindMap && <button type="button" onClick={onCopy} className={BUTTON}>{t("sharedReader.copyMine")}</button>}
        {outdated && (
          <button type="button" onClick={onLoadLatest} disabled={busy} className={BUTTON}>{t("sharedReader.loadLatest")}</button>
        )}
      </div>
    </div>
  );
}
