import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { openInternalNoteLink } from "@/lib/blockNavigation";
import { readClipboardText } from "@/lib/clipboardRead";
import { formatAppDateTime } from "@/lib/dateTime";
import { MessageCircle, RefreshCw } from "lucide-react";
import { wechatCaptureApi, type WechatCaptureStatus, type WechatInboxItem } from "@/lib/pluginApi";
import { collectWechatArticles, parseWechatArticleInput, wechatArticleLinks, WECHAT_ARTICLE_INPUT_LIMIT, WECHAT_CAPTURE_CHANGED_EVENT, WECHAT_CAPTURE_SETTINGS_EVENT } from "@/lib/wechatCapture";
import { WechatManualCapture } from "./WechatManualCapture";

function groupInboxByAccount(items: WechatInboxItem[]) {
  const groups = new Map<string, { id: string; name: string | null; items: WechatInboxItem[] }>();
  for (const item of items) {
    const accountId = item.accountId?.trim();
    const accountName = item.accountName?.trim() || null;
    const id = accountId ? `id:${accountId}` : accountName ? `name:${accountName}` : "unknown";
    const group = groups.get(id);
    if (group) {
      group.name ??= accountName;
      group.items.push(item);
    } else {
      groups.set(id, { id, name: accountName, items: [item] });
    }
  }
  return [...groups.values()];
}

export function WechatCaptureSettings({ onOpenNote }: { onOpenNote?: (noteId: string) => void } = {}) {
  const { t, i18n } = useTranslation();
  const inputId = useId();
  const [status, setStatus] = useState<WechatCaptureStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [text, setText] = useState("");
  const [selectedAccount, setSelectedAccount] = useState("");
  const [manualItemId, setManualItemId] = useState<string | null>(null);
  const mounted = useRef(true);
  const refresh = useCallback(async () => {
    const next = await wechatCaptureApi.status();
    if (mounted.current) setStatus(next);
  }, []);
  useEffect(() => {
    mounted.current = true;
    const update = () => { void refresh().catch((cause) => { if (mounted.current) setError(cause.message); }); };
    const refreshWhenVisible = () => { if (document.visibilityState === "visible") update(); };
    update();
    window.addEventListener(WECHAT_CAPTURE_CHANGED_EVENT, update);
    window.addEventListener(WECHAT_CAPTURE_SETTINGS_EVENT, update);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      mounted.current = false;
      window.removeEventListener(WECHAT_CAPTURE_CHANGED_EVENT, update);
      window.removeEventListener(WECHAT_CAPTURE_SETTINGS_EVENT, update);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [refresh]);
  useEffect(() => {
    if (!status?.items.some((item) => ["queued", "running", "waiting"].includes(item.status))) return;
    const timer = window.setInterval(() => { void refresh().catch((cause) => { if (mounted.current) setError(cause.message); }); }, 2500);
    return () => window.clearInterval(timer);
  }, [status, refresh]);
  const act = async (operation: () => Promise<void>) => {
    setBusy(true); setError(""); setNotice("");
    try { await operation(); await refresh(); }
    catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { if (mounted.current) setBusy(false); }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !status?.pluginReady) return;
    const result = parseWechatArticleInput(text);
    if (result.issue) {
      setNotice("");
      setError(t(`wechatCapture.${result.issue}`));
      return;
    }
    void act(async () => {
      const accepted = await collectWechatArticles(result.links.join("\n"));
      if (mounted.current) { setText(""); setNotice(t("wechatAssistant.accepted", accepted)); }
    });
  };
  const readClipboard = () => void act(async () => {
    let value: string;
    try { value = await readClipboardText(); }
    catch { throw new Error(t("wechatCapture.clipboardUnreadable")); }
    const result = parseWechatArticleInput(value);
    if (result.issue) throw new Error(t(`wechatCapture.${result.issue === "linkMissing" ? "clipboardNoLinks" : result.issue}`));
    if (mounted.current) {
      setText(result.links.join("\n"));
      setNotice(t("wechatCapture.clipboardFilled", { count: result.links.length }));
    }
  });
  const groups = groupInboxByAccount(status?.items ?? []);
  const accountFilter = groups.length > 1 && groups.some((group) => group.id === selectedAccount) ? selectedAccount : "";
  const visibleGroups = accountFilter ? groups.filter((group) => group.id === accountFilter) : groups;
  const button = "shrink-0 whitespace-nowrap rounded-xl border border-app-border/80 bg-app-surface px-3 py-1.5 text-xs font-semibold text-tx-primary transition-all hover:border-emerald-400/50 hover:text-emerald-600 disabled:opacity-50 dark:hover:text-emerald-300";
  return (
    <section className="space-y-4 rounded-2xl border border-emerald-500/20 bg-gradient-to-br from-emerald-500/[0.06] via-app-surface/90 to-teal-500/[0.05] p-4 shadow-xs" aria-label={t("wechatCapture.title")}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2.5 text-sm font-bold text-tx-primary">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600 ring-1 ring-emerald-500/20 dark:text-emerald-300">
            <MessageCircle size={16} />
          </span>
          {t("wechatCapture.title")}
        </h3>
        <button className={button} disabled={busy} onClick={() => void act(refresh)} aria-label={t("wechatAssistant.refresh")}>
          <RefreshCw size={14} className={busy ? "animate-spin" : ""} />
        </button>
      </div>
      <p className="text-xs leading-relaxed text-tx-secondary">{t("wechatCapture.description")}</p>
      {!status && !error && <p className="text-xs text-tx-tertiary">{t("wechatAssistant.loading")}</p>}
      {status && <>
        {!status.pluginReady && <p className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-700 dark:text-amber-300">{t("wechatCapture.pluginRequired")}</p>}
        <form data-wechat-capture-form className="space-y-2.5" onSubmit={submit}>
          <label className="block text-xs font-semibold text-tx-secondary" htmlFor={inputId}>{t("wechatAssistant.paste")}</label>
          <p id={`${inputId}-help`} className="text-xs text-tx-secondary">{t("wechatCapture.copyLinkHelp")}</p>
          <textarea
            id={inputId}
            value={text}
            onChange={(event) => { setText(event.target.value); setError(""); setNotice(""); }}
            aria-describedby={`${inputId}-help`}
            maxLength={WECHAT_ARTICLE_INPUT_LIMIT}
            placeholder={t("wechatCapture.placeholder")}
            className="min-h-24 w-full rounded-xl border border-app-border/80 bg-app-elevated px-3.5 py-2.5 text-sm text-tx-primary outline-none transition focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/15"
          />
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="inline-flex min-h-9 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500 px-4 py-2 text-xs font-semibold text-white shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md disabled:translate-y-0 disabled:opacity-50" disabled={busy || !text.trim() || !status.pluginReady}>
              {t(busy ? "wechatCapture.collecting" : "wechatAssistant.collect")}
            </button>
            {!((window as Window & { nowenDesktop?: { isDesktop?: boolean } }).nowenDesktop?.isDesktop) && typeof navigator.clipboard?.readText === "function" && (
              <button type="button" className={button} disabled={busy || !status.pluginReady} onClick={readClipboard}>
                {t("wechatCapture.readClipboard")}
              </button>
            )}
          </div>
        </form>
      </>}
      {notice && <p role="status" className="rounded-xl bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">{notice}</p>}
      {error && <p role="alert" className="break-words rounded-xl border border-rose-400/35 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-300">{error}</p>}
      {status && <>
        <p className="text-xs text-tx-secondary">{t("wechatCapture.accountHelp")}</p>
        {status.clipboardAvailable === false ? <p className="text-xs text-amber-700 dark:text-amber-300">{t("wechatCapture.upgrade")}</p> : <>
          <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-app-border/75 bg-app-elevated/80 px-3.5 py-2.5 text-xs font-semibold text-tx-primary">
            <input
              type="checkbox"
              checked={status.clipboardPrompt}
              disabled={busy || !status.pluginReady}
              onChange={(event) => { const enabled = event.target.checked; void act(async () => { await wechatCaptureApi.preferences(enabled); }); }}
              className="h-4 w-4 rounded accent-emerald-600"
            />
            {t("wechatCapture.clipboard")}
          </label>
          <p className="text-xs text-tx-tertiary">{t("wechatCapture.clipboardHelp")}</p>
        </>}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-tx-secondary">{t("wechatAssistant.recent")}</h4>
            {groups.length > 1 && (
              <select
                aria-label={t("wechatCapture.filterByAccount")}
                value={accountFilter}
                onChange={(event) => setSelectedAccount(event.target.value)}
                className="max-w-full rounded-xl border border-app-border/80 bg-app-elevated px-2.5 py-1.5 text-xs text-tx-primary focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
              >
                <option value="">{t("wechatCapture.allAccounts")}</option>
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>{group.name || t("wechatCapture.unknownAccount")}</option>
                ))}
              </select>
            )}
          </div>
          {status.items.length === 0 && <p className="rounded-xl border border-dashed border-app-border/75 py-4 text-center text-xs text-tx-tertiary">{t("wechatAssistant.empty")}</p>}
          {visibleGroups.map((group) => (
            <section key={group.id} className="space-y-1.5">
              <h5 className="break-words px-1 text-xs font-semibold text-tx-secondary">{group.name || t("wechatCapture.unknownAccount")}</h5>
              <ul className="space-y-2">
                {group.items.map((item) => {
                  const failed = item.status === "failed";
                  const blocked = failed && item.error?.includes("微信要求完成访问验证");
                  const originalUrl = failed ? wechatArticleLinks(item.url)[0] : undefined;
                  return <li key={item.id} className="space-y-2 rounded-xl border border-app-border/75 bg-app-elevated/85 p-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-tx-primary" title={item.note?.title || item.url}>{item.note?.title || item.url}</p>
                      <p className="mt-0.5 text-xs text-tx-secondary">{t(`wechatAssistant.status.${item.status}`, { defaultValue: item.status })} · {formatAppDateTime(item.createdAt, undefined, undefined, i18n.language)}</p>
                      {failed && (item.source === "browser" || item.error) && (
                        <p className="mt-1 break-words text-xs text-rose-600 dark:text-rose-400">
                          {blocked ? t("wechatCapture.verificationBlocked") : item.source === "browser" ? t("wechatCapture.retryFromBrowser") : item.error}
                        </p>
                      )}
                    </div>
                    {item.note && <button className={button} onClick={() => {
                      if (!item.note) return;
                      if (onOpenNote) onOpenNote(item.note.id);
                      else if (openInternalNoteLink(`note:${item.note.id}`)) {
                        window.dispatchEvent(new Event("nowen:close-settings"));
                      }
                    }}>{t("wechatAssistant.open")}</button>}
                    {failed && <div className="flex flex-wrap items-center gap-2">
                      {originalUrl && <a className={button} href={originalUrl} target="_blank" rel="noopener noreferrer">{t("wechatCapture.openOriginal")}</a>}
                      {originalUrl && status.pluginReady && <button type="button" className={button} disabled={busy} aria-expanded={manualItemId === item.id} onClick={() => setManualItemId(item.id)}>{t("wechatCapture.pasteBody")}</button>}
                      {!blocked && item.source !== "browser" && <button className={button} disabled={busy || !status.pluginReady} onClick={() => void act(async () => { await wechatCaptureApi.retry(item.id); })}>{t("wechatAssistant.retry")}</button>}
                    </div>}
                    {originalUrl && status.pluginReady && manualItemId === item.id && <WechatManualCapture url={originalUrl} onCancel={() => setManualItemId(null)} onSaved={(duplicate) => {
                      setManualItemId(null);
                      setError("");
                      setNotice(t(duplicate ? "wechatCapture.manualDuplicate" : "wechatCapture.manualSaved"));
                    }} />}
                  </li>;
                })}
              </ul>
            </section>
          ))}
        </div>
      </>}
    </section>
  );
}
