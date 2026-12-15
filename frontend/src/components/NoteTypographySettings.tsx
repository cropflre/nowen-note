import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import { resolveDocumentThemeMode } from "@/lib/noteTheme";
import {
  CHINESE_WRITING, HEADING_FONTS, HEADING_LEVELS, HEADING_WEIGHTS,
  normalizeNoteTypography, noteTypographyCss,
  type HeadingLevel, type HeadingStyle, type NoteTypography,
} from "@/lib/noteTypography";

const headingPreview = {
  h1: "text-[1.75rem] font-bold mt-3 mb-3",
  h2: "text-[1.375rem] font-semibold mt-3 mb-2.5",
  h3: "text-[1.125rem] font-semibold mt-3 mb-2",
  h4: "text-lg font-semibold mt-2 mb-2",
  h5: "text-base font-semibold mt-2 mb-1.5",
  h6: "text-sm font-semibold mt-2 mb-1.5",
};
const field = "h-8 w-full min-w-0 rounded-lg border border-app-border bg-app-surface px-2 text-xs text-tx-primary";
const button = "rounded-lg border border-app-border px-2.5 py-1.5 text-xs text-tx-secondary hover:bg-app-hover";

function ColorField({ label, value, fallback, change }: {
  label: string; value?: string; fallback: string; change: (value?: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="min-w-0 space-y-1">
      <span>{label}</span>
      <div className="flex items-center gap-1.5 rounded-lg border border-app-border bg-app-surface px-1.5">
        <input type="color" aria-label={label} value={value ?? fallback}
          className="h-7 w-7 shrink-0 cursor-pointer bg-transparent" onChange={e => change(e.target.value)} />
        <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{value ?? t("typography.auto")}</span>
        <button type="button" disabled={!value} onClick={() => change()}
          aria-label={t("typography.clear", { label })} className="p-1 disabled:opacity-30"><RotateCcw size={12} /></button>
      </div>
    </div>
  );
}

function NumberField({ label, value, change, min = 0, max = 120, step = 1 }: {
  label: string; value?: number; change: (n?: number) => void; min?: number; max?: number; step?: number;
}) {
  const { t } = useTranslation();
  return (
    <label className="min-w-0 space-y-1">
      <span>{label}</span>
      <input type="number" min={min} max={max} step={step} placeholder={t("typography.auto")}
        className={field + " invalid:border-red-500"} value={value ?? ""}
        onChange={e => change(e.target.value === "" ? undefined : e.target.valueAsNumber)} />
    </label>
  );
}

export function NoteTypographySettings({ value, save, fontName, fontSize, compact }: {
  value: NoteTypography; save: (prefs: NoteTypography) => void;
  fontName: string; fontSize: number; compact: boolean;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<NoteTypography | null>(null);
  const [mode, setMode] = useState(() => resolveDocumentThemeMode());
  const [level, setLevel] = useState<HeadingLevel>("h1");
  const prefs = draft ?? value ?? {};
  const patch = (changes: Partial<NoteTypography>) => setDraft({ ...prefs, ...changes });
  const heading = prefs.headings?.[level] ?? {};
  const patchHeading = (changes: HeadingStyle) =>
    patch({ headings: { ...prefs.headings, [level]: { ...heading, ...changes } } });
  const dark = mode === "dark";
  const textKey = dark ? "darkColor" : "color";
  const paperKey = dark ? "darkPaper" : "paper";
  const text = dark ? "#e7e9ee" : "#1f2328";
  const paper = dark ? "#18181b" : "#ffffff";
  const Heading = level;
  return (
    <form className="space-y-3 border-t border-app-border pt-3 text-xs text-tx-secondary"
      onSubmit={event => {
        event.preventDefault();
        if (draft) save(normalizeNoteTypography(draft));
        setDraft(null);
      }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h5 className="font-semibold text-tx-primary">{t("typography.title")}</h5>
        <div className="flex gap-2">
          <button type="button" className={button} onClick={() => patch(CHINESE_WRITING)}>{t("typography.chinese")}</button>
          <button type="button" className={button} onClick={() => setDraft({})}>{t("typography.reset")}</button>
        </div>
      </div>
      <p className="text-[11px] leading-relaxed text-tx-tertiary">{t("typography.hint")}</p>
      <div className="flex items-center gap-1">
        {(["light", "dark"] as const).map(key => (
          <button key={key} type="button" aria-pressed={mode === key} onClick={() => setMode(key)}
            className="rounded-md px-3 py-1.5 aria-pressed:bg-accent-primary/10 aria-pressed:text-accent-primary">
            {t("typography." + key)}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <ColorField label={t("typography.color")} value={prefs[textKey]} fallback={text} change={v => patch({ [textKey]: v })} />
        <ColorField label={t("typography.paper")} value={prefs[paperKey]} fallback={paper} change={v => patch({ [paperKey]: v })} />
      </div>
      <div className="grid grid-cols-3 gap-2">
        <NumberField label={t("typography.lineHeight")} value={prefs.lineHeight} min={1} max={4} step={0.01} change={lineHeight => patch({ lineHeight })} />
        <NumberField label={t("typography.before")} value={prefs.before} change={before => patch({ before })} />
        <NumberField label={t("typography.after")} value={prefs.after} change={after => patch({ after })} />
      </div>
      {(["indent", "tabIndent"] as const).map(key => (
        <label key={key} className="flex cursor-pointer items-center gap-2">
          <input type="checkbox" className="accent-accent-primary" checked={!!prefs[key]}
            onChange={e => patch({ [key]: e.target.checked })} />
          {t("typography." + key)}
        </label>
      ))}
      <details className="rounded-lg border border-app-border px-3 py-2">
        <summary className="cursor-pointer font-medium text-tx-primary">{t("typography.headings")}</summary>
        <div className="mt-3 space-y-3">
          <div className="grid grid-cols-6 gap-1">
            {HEADING_LEVELS.map(key => (
              <button key={key} type="button" aria-pressed={level === key} onClick={() => setLevel(key)}
                className="rounded-md bg-app-hover py-1.5 font-semibold uppercase aria-pressed:bg-accent-primary aria-pressed:text-white">{key}</button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span>{t("typography.font")}</span>
              <select className={field} value={heading.font ?? ""} onChange={e => patchHeading({ font: (e.target.value || undefined) as HeadingStyle["font"] })}>
                <option value="">{t("typography.auto")}</option>
                {Object.keys(HEADING_FONTS).map(key => <option key={key} value={key}>{t("typography." + key)}</option>)}
              </select>
            </label>
            <ColorField label={t("typography.headingColor")} value={heading[textKey]} fallback={prefs[textKey] ?? text}
              change={v => patchHeading({ [textKey]: v })} />
            <NumberField label={t("typography.size")} min={10} max={96} value={heading.size} change={size => patchHeading({ size })} />
            <label className="space-y-1">
              <span>{t("typography.weight")}</span>
              <select className={field} value={heading.weight ?? ""} onChange={e => patchHeading({ weight: (Number(e.target.value) || undefined) as HeadingStyle["weight"] })}>
                <option value="">{t("typography.auto")}</option>
                {HEADING_WEIGHTS.map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(["top", "bottom", "left", "right"] as const).map(side => (
              <NumberField key={side} label={t("typography." + side)} value={heading[side]} change={v => patchHeading({ [side]: v })} />
            ))}
          </div>
        </div>
      </details>
      <div className="overflow-hidden rounded-xl border border-app-border">
        <div className="flex flex-wrap justify-between gap-2 bg-app-hover px-3 py-1.5 text-[11px]">
          <span>{t("settings.livePreviewLabel")}</span>
          <span>{fontName} · {fontSize || t("settings.fontSizeDefault")}{fontSize ? "px" : ""} · {compact ? t("settings.densityCompact") : t("settings.densityCozy")}</span>
        </div>
        <style>{noteTypographyCss(prefs, mode)}</style>
        <div className={"note-typography-preview max-h-64 overflow-auto break-words px-4 py-3 " +
          (dark ? "bg-zinc-900 text-zinc-200" : "bg-white text-zinc-800")}
          style={{ fontFamily: "var(--editor-font-family)", fontSize: fontSize || 14, lineHeight: compact ? 1.5 : 1.6 }}>
          <Heading className={headingPreview[level] + " leading-tight"}>{t("typography.sampleTitle")}</Heading>
          <p>{t("typography.sampleBody")}</p>
          <p>{t("settings.fontPreviewEn")}</p>
        </div>
      </div>
      {draft && <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={button} onClick={() => setDraft(null)}>{t("typography.cancel")}</button>
        <button type="submit" className="rounded-lg bg-accent-primary px-3 py-1.5 font-medium text-white">{t("typography.apply")}</button>
      </div>}
    </form>
  );
}
