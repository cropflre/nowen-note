import React, { createContext, useContext, useEffect } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { X } from "lucide-react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { dialogMotion, overlayMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { formatMoney } from "./financeFormat";
import type { FinanceAccount, FinanceCategory, FinanceCategoryKind } from "./financeTypes";

export interface FinanceContextValue {
  masked: boolean;
  accounts: FinanceAccount[];
  categories: FinanceCategory[];
  today: string;
  /** 账户/分类变化后刷新（余额也随之刷新）。 */
  reloadMeta: () => Promise<void>;
  /** 任何流水/物品写入后通知各视图重新加载。 */
  notifyChanged: () => void;
  changeToken: number;
}

export const FinanceContext = createContext<FinanceContextValue | null>(null);

export function useFinance(): FinanceContextValue {
  const value = useContext(FinanceContext);
  if (!value) throw new Error("useFinance must be used inside FinancePage");
  return value;
}

export function Money({ cents, signed, className }: { cents: number; signed?: boolean; className?: string }) {
  const { masked } = useFinance();
  const { i18n } = useTranslation();
  return <span className={cn("tabular-nums", className)}>{formatMoney(cents, { masked, signed, locale: i18n.language })}</span>;
}

export function useMoneyFormatter(): (cents: number, signed?: boolean) => string {
  const { masked } = useFinance();
  const { i18n } = useTranslation();
  return (cents, signed) => formatMoney(cents, { masked, signed, locale: i18n.language });
}

export function categoryLabel(
  t: TFunction,
  kind: FinanceCategoryKind,
  systemKey: string | null | undefined,
  name: string | null | undefined,
): string {
  if (systemKey) return t(`finance.category.${kind}.${systemKey}`, { defaultValue: name ?? systemKey });
  return name || t("finance.category.uncategorized");
}

/** 服务端错误码优先翻译，其余显示原始信息。 */
export function financeErrorMessage(t: TFunction, error: unknown): string {
  const code = (error as { code?: string } | null)?.code;
  if (code) {
    const translated = t(`finance.errors.code.${code}`, { defaultValue: "" });
    if (translated) return translated;
  }
  return t("finance.errors.save", { message: error instanceof Error ? error.message : String(error) });
}

export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
}) {
  const { t } = useTranslation();
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, open]);

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div {...overlayMotion} className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
          <motion.div
            {...dialogMotion}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            className={cn(
              "flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-app-border bg-app-elevated shadow-2xl sm:rounded-2xl",
              wide ? "sm:max-w-2xl" : "sm:max-w-md",
            )}
          >
            <div className="flex items-center justify-between border-b border-app-border px-4 py-3">
              <h2 className="text-sm font-semibold text-tx-primary">{title}</h2>
              <button type="button" onClick={onClose} aria-label={t("finance.common.close")} className="rounded-md p-1 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary">
                <X size={16} />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
            {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-app-border px-4 py-3" style={{ paddingBottom: "calc(var(--safe-area-bottom, 0px) + 12px)" }}>{footer}</div>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

export function Field({ label, hint, children, className }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={cn("block space-y-1", className)}>
      <span className="text-xs font-medium text-tx-secondary">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-tx-tertiary">{hint}</span>}
    </label>
  );
}

export const inputClass = "h-9 w-full rounded-lg border border-app-border bg-app-surface px-3 text-sm text-tx-primary placeholder:text-tx-tertiary focus:border-accent-primary focus:outline-none focus:ring-1 focus:ring-accent-primary/40";

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  ariaLabel: string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="inline-flex flex-wrap gap-1 rounded-lg bg-app-hover p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "rounded-md px-3 py-1 text-xs font-medium transition-colors",
            value === option.value ? "bg-app-surface text-tx-primary shadow-sm" : "text-tx-secondary hover:text-tx-primary",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <section className={cn("rounded-2xl border border-app-border bg-app-surface p-4", className)}>{children}</section>;
}

export function EmptyState({ text }: { text: string }) {
  return <p className="py-10 text-center text-sm text-tx-tertiary">{text}</p>;
}
