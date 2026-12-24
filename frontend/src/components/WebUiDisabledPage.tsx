import { useTranslation } from "react-i18next";
export default function WebUiDisabledPage() {
  const { t } = useTranslation();
  return (
    <div className="min-h-screen flex items-center justify-center bg-zinc-50 px-6 text-center text-zinc-600">
      <main className="max-w-lg rounded-2xl border border-zinc-200 bg-white p-8 shadow-sm">
        <h1 className="text-xl font-semibold text-zinc-900 mb-3">{t("platformUi.webDisabled")}</h1>
        <p className="text-sm leading-7">
          {t("platformUi.webDisabledHint")}
        </p>
      </main>
    </div>
  );
}
