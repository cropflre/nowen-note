import { translatePlatformMessage } from "@/lib/platformUiMessages";
import { useTranslation } from "react-i18next";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, KeyRound, Loader2, ShieldCheck } from "lucide-react";
import { getDeviceId } from "@/lib/deviceId";
import { setServerUrl } from "@/lib/api";
import { storeAuthTokens } from "@/lib/authSession";
import { fetchLoginRequest, LOGIN_ATTEMPT_TIMEOUT_MS } from "@/lib/loginRequest";
import { isNativeClientRuntime } from "@/lib/serverUrl";
import { completeMobileAccountLogin, isAndroidNativeRuntime } from "@/lib/mobileLocalMode";
import {
  clearTwoFactorLoginChallenge,
  readTwoFactorLoginChallenge,
  TWO_FACTOR_LOGIN_CHALLENGE_EVENT,
  type TwoFactorLoginChallenge,
} from "@/lib/twoFactorLoginChallenge";
import { reloadApp } from "@/lib/nativeRuntimeReload";
import "@/components/center-playful.css";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

function finishLoginNavigation(): void {
  try {
    const raw = new URLSearchParams(window.location.search).get("redirect");
    if (raw && /^\/[A-Za-z0-9_\-./?&=%#]*$/.test(raw) && !raw.startsWith("//")) {
      void reloadApp(() => window.location.replace(raw));
      return;
    }
  } catch {
    /* fall through to a normal reload */
  }
  void reloadApp();
}

export default function TwoFactorLoginChallengeCenter() {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [challenge, setChallenge] = useState<TwoFactorLoginChallenge | null>(() =>
    readTwoFactorLoginChallenge(),
  );
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [shakeTick, setShakeTick] = useState(0);
  useEffect(() => {
    if (error) setShakeTick((n) => n + 1);
  }, [error]);

  const copy = {
    title: t("platformUi.twoTitle"),
    prompt: t("platformUi.twoPrompt"),
    account: t("platformUi.twoAccount"),
    codeLabel: t("platformUi.twoLabel"),
    verify: t("platformUi.twoVerify"),
    back: t("platformUi.twoBack"),
    required: t("platformUi.twoRequired"),
    invalid: t("platformUi.twoInvalid"),
    expired: t("platformUi.twoExpired"),
    failed: t("platformUi.twoFailed"),
    secure: t("platformUi.twoSecure"),
    codePlaceholder: "123456 / xxxxx-xxxxx",
  };

  const refreshChallenge = useCallback(() => {
    setChallenge(readTwoFactorLoginChallenge());
  }, []);

  useEffect(() => {
    window.addEventListener(TWO_FACTOR_LOGIN_CHALLENGE_EVENT, refreshChallenge);
    window.addEventListener("pageshow", refreshChallenge);
    document.addEventListener("visibilitychange", refreshChallenge);
    return () => {
      window.removeEventListener(TWO_FACTOR_LOGIN_CHALLENGE_EVENT, refreshChallenge);
      window.removeEventListener("pageshow", refreshChallenge);
      document.removeEventListener("visibilitychange", refreshChallenge);
    };
  }, [refreshChallenge]);

  useEffect(() => {
    if (!challenge) return;
    const delay = Math.max(0, challenge.expiresAt - Date.now());
    const expiryTimer = window.setTimeout(() => {
      clearTwoFactorLoginChallenge();
      void reloadApp();
    }, delay + 25);
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(expiryTimer);
      window.clearTimeout(focusTimer);
    };
  }, [challenge]);

  useEffect(() => {
    if (!challenge) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || loading) return;
      event.preventDefault();
      clearTwoFactorLoginChallenge();
      void reloadApp();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [challenge, loading]);

  const returnToPassword = useCallback(() => {
    if (loading) return;
    clearTwoFactorLoginChallenge();
    void reloadApp();
  }, [loading]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loading) return;

    const current = readTwoFactorLoginChallenge();
    if (!current || !challenge || current.ticket !== challenge.ticket) {
      clearTwoFactorLoginChallenge();
      setError("登录验证已过期，请重新输入账号密码");
      void reloadApp();
      return;
    }

    const normalizedCode = code.trim();
    if (!normalizedCode) {
      setError("请输入验证码或恢复码");
      inputRef.current?.focus();
      return;
    }

    setLoading(true);
    setError("");
    try {
      const init: RequestInit = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          ticket: current.ticket,
          code: normalizedCode,
          deviceId: getDeviceId(),
        }),
      };
      // 与登录页一致：客户端偶发第一次 POST 没有任何响应，自动补发一次；网页端不补发。
      const response = isNativeClientRuntime()
        ? await fetchLoginRequest(current.verifyUrl, init, { timeoutMs: LOGIN_ATTEMPT_TIMEOUT_MS })
        : await fetch(current.verifyUrl, init);
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        if (data?.code === "TFA_TICKET_EXPIRED" || data?.code === "TFA_NOT_ENABLED") {
          clearTwoFactorLoginChallenge();
          setError("登录验证已过期，请重新输入账号密码");
          window.setTimeout(() => { void reloadApp(); }, 300);
          return;
        }
        if (data?.code === "TFA_INVALID_CODE") {
          setError("验证码或恢复码不正确，请重试");
          setCode("");
          window.setTimeout(() => inputRef.current?.focus(), 0);
          return;
        }
        setError(data?.error || "验证失败，请稍后重试");
        return;
      }

      if (!data?.token || !data?.user) {
        setError("验证失败，请稍后重试");
        return;
      }

      // 刷新后客户端按服务器地址校验令牌：先写入签发令牌的服务器，否则会退回登录页。
      if (typeof current.serverUrl === "string" && current.serverUrl) {
        setServerUrl(current.serverUrl);
        localStorage.setItem("nowen-server-url-last", current.serverUrl);
      }
      if (isAndroidNativeRuntime()) completeMobileAccountLogin();
      storeAuthTokens({ token: data.token, refreshToken: data.refreshToken ?? null });
      clearTwoFactorLoginChallenge();
      finishLoginNavigation();
    } catch (requestError: any) {
      setError(requestError?.message || "验证失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  };

  if (!challenge) return null;

  return (
    <div
      className="fixed inset-0 z-[500] flex items-center justify-center overflow-y-auto bg-black/50 px-4 py-8 backdrop-blur-sm"
      style={{
        paddingTop: "calc(var(--safe-area-top) + 24px)",
        paddingBottom: "calc(var(--safe-area-bottom) + 24px)",
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="two-factor-login-title"
      data-swipe-blocker="two-factor-login"
    >
      <MobileBackClose onBack={returnToPassword} />
      <div className="nowen-center-surface w-full max-w-[420px] rounded-3xl border border-app-border p-6 shadow-dialog sm:p-8">
        <div className="text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-primary/10 text-accent-primary">
            <ShieldCheck size={24} />
          </div>
          <h1 id="two-factor-login-title" className="mt-4 text-xl font-semibold tracking-tight text-tx-primary">
            {copy.title}
          </h1>
          <p className="mt-2 text-sm leading-6 text-tx-secondary">
            {copy.prompt}
          </p>
          {challenge.username && (
            <p className="mt-2 truncate text-xs text-tx-tertiary">
              {copy.account} <span className="font-medium text-tx-primary">{challenge.username}</span>
            </p>
          )}
        </div>

        <form className={`mt-6 space-y-4 ${shakeTick > 0 && error ? "nowen-center-shake" : ""}`} onSubmit={handleSubmit}>
          <div className="space-y-1.5">
            <label htmlFor="two-factor-login-code" className="text-xs font-medium text-tx-secondary">
              {copy.codeLabel}
            </label>
            <div className="relative">
              <KeyRound className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-tx-tertiary" />
              <input
                ref={inputRef}
                id="two-factor-login-code"
                type="text"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder={copy.codePlaceholder}
                autoComplete="one-time-code"
                inputMode="text"
                spellCheck={false}
                autoCapitalize="none"
                className="block w-full rounded-xl border border-app-border bg-app-bg py-2.5 pl-10 pr-3.5 font-mono text-sm tracking-wider text-tx-primary outline-none transition-colors focus:border-accent-primary focus:ring-2 focus:ring-accent-primary/20"
              />
            </div>
            <p className="text-xs text-tx-tertiary">{copy.secure}</p>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-red-500/20 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-600 dark:text-red-400">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{translatePlatformMessage(t, error)}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="nowen-press flex w-full items-center justify-center rounded-full bg-accent-primary px-4 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-accent-primary/90 focus:outline-none focus:ring-2 focus:ring-accent-primary/40 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : copy.verify}
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={returnToPassword}
            className="nowen-press w-full rounded-full py-1.5 text-xs text-tx-tertiary transition-colors hover:text-accent-primary disabled:opacity-50"
          >
            {copy.back}
          </button>
        </form>
      </div>
    </div>
  );
}
