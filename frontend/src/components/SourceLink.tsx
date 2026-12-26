import { useTranslation } from "react-i18next";

export function SourceLink() {
  const { t } = useTranslation();
  return (
    <a
      href={import.meta.env.NOWEN_SOURCE_URL || "https://github.com/cropflre/nowen-note"}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-block text-xs text-zinc-600 underline underline-offset-2 hover:text-accent-primary dark:text-zinc-300"
    >
      {t("about.sourceCode")}
    </a>
  );
}
