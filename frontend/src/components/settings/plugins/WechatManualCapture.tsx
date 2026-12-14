import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { savePastedWechatArticle } from "@/lib/wechatCapture";

export function WechatManualCapture({ url, onCancel, onSaved }: {
  url: string;
  onCancel: () => void;
  onSaved: (duplicate: boolean) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const field = "block w-full rounded-xl border border-app-border/80 bg-app-elevated px-3 py-2 text-sm text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/40";

  return <form data-wechat-capture-form className="space-y-2 border-t border-app-border/75 pt-3" onSubmit={async (event) => {
    event.preventDefault();
    if (saving || !body.trim()) return;
    setSaving(true);
    setError("");
    try { onSaved((await savePastedWechatArticle(url, title, body)).duplicate); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t("wechatCapture.manualSaveFailed")); }
    finally { setSaving(false); }
  }}>
    <p id={`${id}-hint`} className="text-xs leading-relaxed text-tx-secondary">{t("wechatCapture.manualHelp")}</p>
    <label className="block text-xs font-medium text-tx-primary" htmlFor={`${id}-body`}>{t("wechatCapture.manualBody")}</label>
    <textarea id={`${id}-body`} className={`${field} min-h-28`} aria-describedby={`${id}-hint`} value={body} onChange={(event) => setBody(event.target.value)} autoFocus />
    <label className="block text-xs font-medium text-tx-primary" htmlFor={`${id}-title`}>{t("wechatCapture.manualTitle")}</label>
    <input id={`${id}-title`} className={field} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={300} />
    {error && <p role="alert" className="break-words text-xs text-accent-danger">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" size="sm" disabled={saving || !body.trim()}>{t(saving ? "wechatCapture.collecting" : "wechatCapture.manualSave")}</Button>
      <Button type="button" variant="outline" size="sm" disabled={saving} onClick={onCancel}>{t("wechatCapture.manualCancel")}</Button>
    </div>
  </form>;
}
