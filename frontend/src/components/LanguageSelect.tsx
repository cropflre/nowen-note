import { useState } from "react";
import { changeAppLanguage } from "@/i18n";
import { useTranslation } from "react-i18next";
import { appLanguages, normalizeAppLanguage } from "@/i18n/locale";

export default function LanguageSelect() {
  const { t, i18n } = useTranslation();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex flex-col gap-1">
    <select disabled={pending} aria-busy={pending}
      aria-label={t("language.label")}
      value={normalizeAppLanguage(i18n?.resolvedLanguage || i18n?.language)}
      onChange={(event) => {
        const language = normalizeAppLanguage(event.currentTarget.value);
        setPending(true); setFailed(false);
        void changeAppLanguage(language, true).catch(() => setFailed(true)).finally(() => setPending(false));
      }}
      className="min-h-10 shrink-0 rounded-xl border border-app-border bg-app-surface px-3 text-xs font-medium text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary sm:min-h-8"
    >
      {Object.entries(appLanguages).map(([code, name]) => (
        <option key={code} value={code} lang={code}>{name}</option>
      ))}
    </select>
    {failed && <span role="alert" className="text-xs text-red-500">{t("common.operationFailed")}</span>}
    </div>
  );
}
