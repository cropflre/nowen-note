import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { useTranslation } from "react-i18next";
import { BellRing, Check, Clock3, Eye, Pencil, Send, Trash2, X } from "lucide-react";
import { getEffectiveTimeZone } from "@/lib/dateTime";
import { taskDigestApi, type TaskDigestConfig, type TaskDigestPreview, type TaskDigestWebhook } from "@/lib/taskDigestApi";

const DIGEST_EVENTS = new Set(["task.digest.morning", "task.digest.evening", "task.due"]);

// Only manage dedicated task-digest destinations here. Generic "*" or
// multi-purpose subscriptions must never be edited/deleted by accident.
export function isDedicatedDigestWebhook(hook: Pick<TaskDigestWebhook, "events">): boolean {
  return hook.events.length > 0 && hook.events.every((event) => DIGEST_EVENTS.has(event));
}

function previewDestination(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    // Destinations may contain an authentication token in the query string.
    return `${url.origin}${url.pathname === "/" ? "" : "/•••"}${url.search ? "?•••" : ""}`;
  } catch {
    return "HTTPS Webhook";
  }
}

function requestErrorKey(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason);
  switch (message) {
    case "时间或时区格式不正确": return "taskDigest.invalidTime";
    case "Webhook 仅支持 HTTPS URL": return "taskDigest.urlUnsafe";
    case "Webhook 不存在": return "taskDigest.webhookMissing";
    case "Unauthorized":
    case "HTTP 401": return "taskDigest.unauthorized";
    default: return "taskDigest.requestFailed";
  }
}

function validateDestination(rawUrl: string): string | null {
  if (rawUrl.length > 2048) return "taskDigest.urlTooLong";
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) {
      return "taskDigest.urlUnsafe";
    }
    return null;
  } catch {
    return "taskDigest.urlInvalid";
  }
}

const defaultConfig: TaskDigestConfig = {
  userId: "", morningEnabled: 0, eveningEnabled: 0, dueEnabled: 0,
  morningTime: "09:00", eveningTime: "21:00",
  timezone: getEffectiveTimeZone() || "Asia/Shanghai",
};

export default function TaskDigestSettings() {
  const { t } = useTranslation();
  const [config, setConfig] = useState<TaskDigestConfig>(defaultConfig);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhooks, setWebhooks] = useState<TaskDigestWebhook[]>([]);
  const [otherWebhookCount, setOtherWebhookCount] = useState(0);
  const [editingWebhookId, setEditingWebhookId] = useState<string | null>(null);
  const [editingWebhookUrl, setEditingWebhookUrl] = useState("");
  const [newSecret, setNewSecret] = useState("");
  const [preview, setPreview] = useState<TaskDigestPreview | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    Promise.all([taskDigestApi.get(), taskDigestApi.listWebhooks()]).then(([saved, hooks]) => {
      if (!active) return;
      setConfig(saved);
      setWebhooks(hooks.filter(isDedicatedDigestWebhook));
      setOtherWebhookCount(hooks.filter((hook) =>
        !isDedicatedDigestWebhook(hook) && (hook.events.includes("*") || hook.events.some((event) => DIGEST_EVENTS.has(event)))).length);
    }).catch((reason) => { if (active) setError(requestErrorKey(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const update = (values: Partial<TaskDigestConfig>) => setConfig((value) => ({ ...value, ...values }));
  const refreshWebhooks = async () => {
    const hooks = await taskDigestApi.listWebhooks();
    setWebhooks(hooks.filter(isDedicatedDigestWebhook));
    setOtherWebhookCount(hooks.filter((hook) =>
      !isDedicatedDigestWebhook(hook) && (hook.events.includes("*") || hook.events.some((event) => DIGEST_EVENTS.has(event)))).length);
  };
  const startEditing = (hook: TaskDigestWebhook) => {
    setEditingWebhookId(hook.id);
    setEditingWebhookUrl(hook.url);
    setError(""); setMessage("");
  };
  const saveEditedWebhook = async (hook: TaskDigestWebhook) => {
    const destination = editingWebhookUrl.trim();
    const validationError = validateDestination(destination);
    if (validationError) { setError(validationError); return; }
    if (webhooks.some((other) => other.id !== hook.id && other.url === destination)) {
      setError("taskDigest.alreadyBound"); return;
    }
    await run(async () => {
      await taskDigestApi.updateWebhook(hook.id, destination);
      await refreshWebhooks();
      setEditingWebhookId(null);
      setEditingWebhookUrl("");
      setMessage("taskDigest.addressUpdated");
    });
  };
  const removeWebhook = async (hook: TaskDigestWebhook) => {
    if (!window.confirm(t("taskDigest.removeConfirm"))) return;
    await run(async () => {
      await taskDigestApi.removeWebhook(hook.id);
      await refreshWebhooks();
      if (editingWebhookId === hook.id) { setEditingWebhookId(null); setEditingWebhookUrl(""); }
      setMessage("taskDigest.addressRemoved");
    });
  };
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError(""); setMessage("");
    try { await action(); }
    catch (reason) { setError(requestErrorKey(reason)); }
    finally { setBusy(false); }
  };

  return (
    <section
      className="space-y-4 rounded-2xl border border-app-border/80 bg-app-elevated/85 p-5 shadow-xs backdrop-blur-sm"
      aria-label={t("taskDigest.title")}
    >
      <div className="flex items-start gap-3">
        <motion.span
          whileHover={{ rotate: [0, -10, 10, 0], scale: 1.08 }}
          transition={{ duration: 0.4 }}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500/20 via-sky-400/18 to-violet-500/20 text-indigo-600 ring-1 ring-indigo-500/20 dark:text-indigo-300"
        >
          <BellRing size={18} />
        </motion.span>
        <div className="flex-1">
          <h3 className="text-sm font-bold text-tx-primary">{t("taskDigest.title")}</h3>
          <p className="mt-0.5 text-xs leading-5 text-tx-secondary">
            {t("taskDigest.description")}
          </p>
        </div>
      </div>

      {loading ? (
        <p className="text-xs text-tx-tertiary">{t("taskDigest.loading")}</p>
      ) : (
        <>
          <div className="grid gap-3 md:grid-cols-2">
            {([
              ["morningEnabled", "morningTime", "taskDigest.morning"],
              ["eveningEnabled", "eveningTime", "taskDigest.evening"],
            ] as const).map(([enabled, time, label]) => (
              <label key={enabled} className="space-y-2.5 rounded-xl border border-app-border/75 bg-app-surface/90 p-3.5 text-xs transition-colors hover:border-indigo-400/35">
                <span className="flex items-center justify-between">
                  <span className="font-semibold text-tx-primary">{t(label)}</span>
                  <input type="checkbox" checked={!!config[enabled]} onChange={(e) => update({ [enabled]: e.target.checked ? 1 : 0 })} className="accent-indigo-600" />
                </span>
                <span className="flex items-center gap-2 text-tx-secondary">
                  <Clock3 size={13} className="text-indigo-500" />
                  <input type="time" value={config[time]} onChange={(e) => update({ [time]: e.target.value })} className="rounded-xl border border-app-border/80 bg-app-bg px-2.5 py-1 text-tx-primary outline-none focus:border-accent-primary" />
                </span>
              </label>
            ))}
          </div>

          <label className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-app-border/75 bg-app-surface/90 p-3.5 text-xs transition-colors hover:border-indigo-400/35">
            <span>
              <span className="font-semibold text-tx-primary">{t("taskDigest.dueReminder")}</span>
              <span className="mt-1 block text-tx-secondary">{t("taskDigest.dueDescription")}</span>
            </span>
            <input type="checkbox" checked={!!config.dueEnabled} onChange={(e) => update({ dueEnabled: e.target.checked ? 1 : 0 })} className="mt-0.5 accent-indigo-600" />
          </label>

          <label className="block text-xs font-semibold text-tx-secondary">
            {t("taskDigest.timezone")}
            <input value={config.timezone} onChange={(e) => update({ timezone: e.target.value })} placeholder="Asia/Shanghai" className="mt-1.5 w-full rounded-xl border border-app-border/80 bg-app-surface px-3 py-2 font-normal text-tx-primary outline-none focus:border-accent-primary" />
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <button disabled={busy} onClick={() => void run(async () => { setConfig(await taskDigestApi.save(config)); setMessage("taskDigest.configSaved"); })} className="rounded-xl bg-gradient-to-r from-indigo-500 to-sky-500 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-all hover:brightness-105 active:scale-95 disabled:opacity-50">
              {t("taskDigest.saveSettings")}
            </button>
            <button disabled={busy} onClick={() => void run(async () => { setPreview(await taskDigestApi.preview("morning")); })} className="inline-flex items-center gap-1.5 rounded-xl border border-app-border/80 bg-app-surface px-3 py-2 text-xs font-medium text-tx-secondary transition-colors hover:border-accent-primary/35 hover:text-tx-primary">
              <Eye size={13} />{t("taskDigest.previewMorning")}
            </button>
            <button disabled={busy} onClick={() => void run(async () => { setPreview(await taskDigestApi.preview("evening")); })} className="inline-flex items-center gap-1.5 rounded-xl border border-app-border/80 bg-app-surface px-3 py-2 text-xs font-medium text-tx-secondary transition-colors hover:border-accent-primary/35 hover:text-tx-primary">
              <Eye size={13} />{t("taskDigest.previewEvening")}
            </button>
          </div>

          {preview && (
            <div className="rounded-xl border border-indigo-400/25 bg-indigo-500/[0.05] p-3.5 text-xs">
              <p className="font-bold text-tx-primary">{preview.date} · {t(preview.kind === "morning" ? "taskDigest.morning" : "taskDigest.evening")}</p>
              <p className="mt-1.5 text-tx-secondary">{t(preview.kind === "morning" ? "taskDigest.morningSummary" : "taskDigest.eveningSummary", preview.counts)}</p>
              {preview.tasks.map((task) => <p key={task.taskId} className="mt-1 text-tx-tertiary">· {task.title}</p>)}
              <button disabled={busy} onClick={() => void run(async () => { await taskDigestApi.test(preview.kind); setMessage("taskDigest.testQueued"); })} className="mt-3 inline-flex items-center gap-1 font-semibold text-indigo-600 hover:underline dark:text-indigo-300">
                <Send size={13} />{t("taskDigest.sendTest")}
              </button>
            </div>
          )}

          <div className="space-y-3 border-t border-app-border/70 pt-3.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-bold text-tx-primary">{t("taskDigest.destinations")}</p>
              <span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-[11px] font-medium text-indigo-600 dark:text-indigo-300">
                {t("taskDigest.destinationCount", { count: webhooks.length })}
              </span>
            </div>
            <p className="text-tx-secondary">{t("taskDigest.destinationDescription")}</p>
            <p className="text-tx-tertiary">{t("taskDigest.pushPlusBefore")} <code className="break-all rounded bg-app-hover px-1 py-0.5">https://www.pushplus.plus/send/{t("taskDigest.pushPlusToken")}?template=json</code>{t("taskDigest.pushPlusAfter")}</p>
            {webhooks.length === 0 ? (
              <p className="rounded-xl border border-dashed border-app-border/80 bg-app-bg/50 p-3.5 text-tx-tertiary">{t("taskDigest.noDestinations")}</p>
            ) : (
              <ul className="space-y-2" aria-label={t("taskDigest.destinationList")}>
                {webhooks.map((hook) => (
                  <li key={hook.id} className="min-w-0 rounded-xl border border-app-border/75 bg-app-surface/90 p-3">
                    {editingWebhookId === hook.id ? (
                      <div className="space-y-2">
                        <label className="block font-semibold text-tx-primary" htmlFor={`digest-edit-${hook.id}`}>{t("taskDigest.editAddress")}</label>
                        <input
                          id={`digest-edit-${hook.id}`}
                          aria-label={t("taskDigest.editWebhookAddress")}
                          type="url"
                          value={editingWebhookUrl}
                          onChange={(event) => setEditingWebhookUrl(event.target.value)}
                          className="w-full min-w-0 rounded-xl border border-app-border bg-app-bg px-3 py-2 outline-none focus:border-accent-primary"
                        />
                        <div className="flex flex-wrap gap-2">
                          <button type="button" disabled={busy || !editingWebhookUrl.trim() || editingWebhookUrl.trim() === hook.url}
                            onClick={() => void saveEditedWebhook(hook)}
                            className="rounded-xl bg-indigo-600 px-3 py-1.5 font-semibold text-white disabled:opacity-50">{t("taskDigest.saveEdit")}</button>
                          <button type="button" disabled={busy}
                            onClick={() => { setEditingWebhookId(null); setEditingWebhookUrl(""); setError(""); }}
                            className="inline-flex items-center gap-1 rounded-xl border border-app-border px-3 py-1.5 text-tx-secondary"><X size={13} />{t("taskDigest.cancel")}</button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="break-all font-mono text-tx-primary" title={t("taskDigest.maskedUrl")}>{previewDestination(hook.url)}</p>
                          <p className="mt-1 text-tx-tertiary">{t(hook.isActive === 0 ? "taskDigest.disabled" : "taskDigest.enabled")} · {t("taskDigest.digest")}</p>
                        </div>
                        <div className="flex shrink-0 gap-2">
                          <button type="button" disabled={busy} onClick={() => startEditing(hook)}
                            aria-label={t("taskDigest.editLabel", { destination: previewDestination(hook.url) })}
                            className="inline-flex items-center gap-1 rounded-xl border border-app-border/80 bg-app-elevated px-2.5 py-1.5 font-medium text-tx-secondary transition-colors hover:text-tx-primary disabled:opacity-50"><Pencil size={13} />{t("taskDigest.edit")}</button>
                          <button type="button" disabled={busy} onClick={() => void removeWebhook(hook)}
                            aria-label={t("taskDigest.unbindLabel", { destination: previewDestination(hook.url) })}
                            className="inline-flex items-center gap-1 rounded-xl border border-rose-500/30 bg-rose-500/8 px-2.5 py-1.5 font-medium text-rose-600 transition-colors hover:bg-rose-500/16 disabled:opacity-50 dark:text-rose-300"><Trash2 size={13} />{t("taskDigest.unbind")}</button>
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {otherWebhookCount > 0 && (
              <p className="text-tx-tertiary">
                {t("taskDigest.otherWebhooks", { count: otherWebhookCount })}
              </p>
            )}
            <div className="flex min-w-0 flex-wrap gap-2">
              <input aria-label={t("taskDigest.webhookAddress")} type="url" value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://example.com/webhook" className="min-w-0 flex-[1_1_210px] rounded-xl border border-app-border/80 bg-app-surface px-3 py-2 outline-none focus:border-accent-primary" />
              <button type="button" disabled={busy || !webhookUrl.trim()} onClick={() => {
                const url = webhookUrl.trim();
                const invalid = validateDestination(url);
                if (invalid) { setError(invalid); return; }
                if (webhooks.some((hook) => hook.url === url)) { setError("taskDigest.alreadyBound"); return; }
                void run(async () => {
                  const created = await taskDigestApi.addWebhook(url);
                  await refreshWebhooks();
                  setWebhookUrl("");
                  setNewSecret(created.secret);
                  setMessage("taskDigest.addressBound");
                });
              }} className="rounded-xl border border-indigo-400/35 bg-indigo-500/10 px-3.5 py-2 font-semibold text-indigo-600 transition-colors hover:bg-indigo-500/18 disabled:opacity-50 dark:text-indigo-300">{t("taskDigest.bindAddress")}</button>
            </div>
            {newSecret && (
              <div className="rounded-xl border border-amber-400/40 bg-amber-500/[0.08] p-3 text-amber-800 dark:text-amber-200">
                <p>{t("taskDigest.secretOnce")}</p>
                <code className="mt-1 block break-all rounded-lg bg-app-surface/80 px-2 py-1">{newSecret}</code>
                <button type="button" className="mt-2 font-semibold underline" onClick={() => setNewSecret("")}>{t("taskDigest.secretSaved")}</button>
              </div>
            )}
          </div>
        </>
      )}
      {message && <p role="status" className="flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400"><Check size={14} />{t(message)}</p>}
      {error && <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">{t(error)}</p>}
    </section>
  );
}
