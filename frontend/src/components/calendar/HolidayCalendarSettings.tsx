import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Settings2 } from "lucide-react";
import { useHolidayCalendar } from "@/hooks/useHolidayCalendar";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";

/**
 * `row` is a full-width disclosure row (moments calendar). `popover` keeps the same
 * settings behind a compact button, so a calendar header can stay on one line.
 */
export function HolidayCalendarSettings({ year, variant = "row" }: { year: number; variant?: "row" | "popover" }) {
  const { t } = useTranslation();
  const calendar = useHolidayCalendar([year]);
  const state = calendar.getYear(year);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);

  const close = () => { if (detailsRef.current) detailsRef.current.open = false; };
  useMobileBackClose(variant === "popover" && open, close);

  useEffect(() => {
    if (variant !== "popover" || !open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!detailsRef.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open, variant]);

  const content = (
    <div className={variant === "popover" ? "flex flex-col items-start gap-2" : "mt-2 flex flex-col items-start gap-2 pb-1"}>
      <label className="flex items-center gap-2 font-medium text-tx-primary">
        <input type="checkbox" checked={calendar.enabled} onChange={(event) => calendar.setEnabled(event.target.checked)} />
        {t("holidayCalendar.enable")}
      </label>
      <p>{t("holidayCalendar.description")}</p>
      <p className="text-tx-tertiary">{t("holidayCalendar.updates")}</p>
      {calendar.enabled && <>
        {state.data ? <>
          <span>{t(`holidayCalendar.${state.origin}`, { year })}</span>
          <a href={state.data.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-accent-primary hover:underline">{t("holidayCalendar.source")}</a>
        </> : <p>{t("holidayCalendar.unknown", { year })}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={state.status === "loading"} onClick={() => void calendar.refresh(year, true)} className="rounded border border-app-border px-2 py-1 hover:bg-app-hover disabled:opacity-50">
            {t(state.status === "loading" ? "holidayCalendar.loading" : "holidayCalendar.refresh")}
          </button>
          <span role="status">{state.status === "fallback" || state.status === "updated" ? t(`holidayCalendar.${state.status}`) : ""}</span>
        </div>
      </>}
      {calendar.storageError && <p role="status">{t("holidayCalendar.storageError")}</p>}
    </div>
  );

  if (variant === "popover") {
    return (
      <details
        ref={detailsRef}
        className="group relative shrink-0 text-xs text-tx-secondary"
        onToggle={(event) => setOpen(event.currentTarget.open)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing || !detailsRef.current?.open) return;
          event.stopPropagation();
          detailsRef.current.open = false;
          detailsRef.current.querySelector("summary")?.focus();
        }}
      >
        <summary className="flex cursor-pointer select-none list-none items-center gap-1.5 rounded-xl border border-app-border/80 bg-app-surface/85 px-2.5 py-1.5 font-medium text-tx-secondary shadow-sm transition-colors hover:border-accent-primary/40 hover:text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary [&::-webkit-details-marker]:hidden">
          <Settings2 size={13} aria-hidden="true" />
          <span>{t("holidayCalendar.settings")}</span>
          <ChevronDown size={12} aria-hidden="true" className="transition-transform group-open:rotate-180" />
        </summary>
        <div className="absolute right-0 top-full z-30 mt-1.5 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-app-border bg-app-elevated p-3 shadow-xl">
          {content}
        </div>
      </details>
    );
  }

  return (
    <details className="shrink-0 border-b border-app-border px-4 py-2 text-xs text-tx-secondary">
      <summary className="w-fit cursor-pointer select-none">{t("holidayCalendar.settings")}</summary>
      {content}
    </details>
  );
}
