import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import { useTranslation } from "react-i18next";
import { CODE_BLOCK_TOOL_BUTTON_CLASS } from "@/lib/codeBlockPresentation";
import { buildHtmlPlaygroundDocument, isHtmlPlaygroundLanguage } from "@/lib/htmlPlayground";
import { HtmlPresentation } from "./HtmlPresentation";

/** Only an explicit click creates the script-enabled frame; reruns use a fresh source snapshot. */
export function HtmlCodeBlockRunButton({ language, source }: { language: string; source: string }) {
  const { t } = useTranslation();
  const [run, setRun] = useState<{ source: string; id: number } | null>(null);
  const supported = isHtmlPlaygroundLanguage(language);
  useEffect(() => {
    if (!supported) setRun(null);
  }, [supported]);
  if (!supported) return null;
  const label = t("htmlPlayground.run", "运行 HTML");
  const startRun = () => setRun((previous) => ({ source: buildHtmlPlaygroundDocument(source), id: (previous?.id ?? 0) + 1 }));
  return (
    <>
      <button
        type="button"
        className={CODE_BLOCK_TOOL_BUTTON_CLASS}
        aria-label={label}
        title={label}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => { event.stopPropagation(); startRun(); }}
      >
        <Play size={13} /><span className="hidden sm:inline">{label}</span>
      </button>
      {run && <HtmlPresentation runId={run.id} source={run.source} onRun={startRun} onClose={() => setRun(null)} />}
    </>
  );
}
