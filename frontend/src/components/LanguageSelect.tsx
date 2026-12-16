import { useTranslation } from "react-i18next";
import { appLanguages, normalizeAppLanguage } from "@/i18n/locale";

export default function LanguageSelect() {
  const { t, i18n } = useTranslation();
  return (
    <select
      aria-label={t("language.label")}
      value={normalizeAppLanguage(i18n?.resolvedLanguage || i18n?.language)}
      onChange={(event) => {
        const language = normalizeAppLanguage(event.currentTarget.value);
        try {
          localStorage.setItem("i18nextLng", language);
        } catch {
          // 浏览器禁用存储时，仍允许在当前页面切换。
        }
        void i18n.changeLanguage(language);
      }}
      className="min-h-10 shrink-0 rounded-xl border border-app-border bg-app-surface px-3 text-xs font-medium text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary sm:min-h-8"
    >
      {Object.entries(appLanguages).map(([code, name]) => (
        <option key={code} value={code} lang={code}>{name}</option>
      ))}
    </select>
  );
}
