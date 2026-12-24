import React, { createContext, useContext, useEffect } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Sparkles, X } from "lucide-react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { dialogMotion, overlayMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { formatMoney, groupCategories } from "./financeFormat";
import type { FinanceAccount, FinanceCategory, FinanceCategoryKind } from "./financeTypes";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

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
  return <span className={cn("tabular-nums tracking-tight", className)}>{formatMoney(cents, { masked, signed, locale: i18n.language })}</span>;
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
  parent?: Pick<FinanceCategory, "systemKey" | "name"> | null,
): string {
  const label = systemKey
    ? t(`finance.category.${kind}.${systemKey}`, { defaultValue: name ?? systemKey })
    : name || t("finance.category.uncategorized");
  return parent ? `${categoryLabel(t, kind, parent.systemKey, parent.name)} / ${label}` : label;
}

export function CategoryOptions({ categories, showKind }: { categories: FinanceCategory[]; showKind?: boolean }) {
  const { t } = useTranslation();
  return groupCategories(categories).flatMap(({ parent, children }) =>
    [parent, ...children].map((category) => (
      <option key={category.id} value={category.id}>
        {showKind && `${t(`finance.type.${category.kind}`)} · `}
        {categoryLabel(t, category.kind, category.systemKey, category.name, category.parentId ? parent : null)}
      </option>
    )),
  );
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
  headerContent,
  topGlowClassName,
  onClose,
  children,
  footer,
  wide,
}: {
  open: boolean;
  title: string;
  headerContent?: React.ReactNode;
  topGlowClassName?: string;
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
        <motion.div
          {...overlayMotion}
          className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 backdrop-blur-[2px] sm:items-center sm:p-4"
          onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
        >
          <MobileBackClose onBack={onClose} />
          <motion.div
            {...dialogMotion}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            className={cn(
              "relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[26px] border border-app-border/80 bg-app-elevated shadow-2xl sm:rounded-[26px]",
              wide ? "sm:max-w-2xl" : "sm:max-w-md",
            )}
          >
            {topGlowClassName && (
              <div
                aria-hidden
                className={cn(
                  "pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b transition-colors duration-300",
                  topGlowClassName,
                )}
              />
            )}
            <div className="relative z-10 flex items-center justify-between gap-2 border-b border-app-border/60 px-5 py-3">
              {headerContent ?? <h2 className="text-sm font-semibold text-tx-primary">{title}</h2>}
              <button
                type="button"
                onClick={onClose}
                aria-label={t("finance.common.close")}
                className="shrink-0 rounded-full p-1.5 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary"
              >
                <X size={16} />
              </button>
            </div>
            <div className="relative z-10 min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
            {footer && (
              <div
                className="relative z-10 flex flex-wrap items-center justify-end gap-2 border-t border-app-border/60 bg-app-surface/50 px-5 py-3"
                style={{ paddingBottom: "calc(var(--safe-area-bottom, 0px) + 12px)" }}
              >
                {footer}
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

export function Field({ label, hint, children, className }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={cn("block space-y-1.5", className)}>
      <span className="text-xs font-medium text-tx-secondary">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-tx-tertiary">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "h-9 w-full rounded-xl border border-app-border/80 bg-app-surface/90 px-3 text-sm text-tx-primary placeholder:text-tx-tertiary transition-all focus:border-accent-primary focus:bg-app-surface focus:outline-none focus:ring-2 focus:ring-accent-primary/20";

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
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className="inline-flex flex-wrap gap-1 rounded-full border border-app-border/70 bg-app-hover/70 p-1"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "rounded-full px-3.5 py-1 text-xs font-medium transition-all duration-200",
            value === option.value
              ? "bg-app-surface text-tx-primary shadow-sm ring-1 ring-app-border/60"
              : "text-tx-secondary hover:text-tx-primary",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Card({
  children,
  className,
  interactive,
}: {
  children: React.ReactNode;
  className?: string;
  interactive?: boolean;
}) {
  return (
    <section
      className={cn(
        "rounded-[22px] border border-app-border/75 bg-app-surface/90 p-4 shadow-[0_2px_12px_-4px_rgba(15,23,42,0.06)] backdrop-blur-sm transition-all duration-200 dark:shadow-[0_4px_20px_-6px_rgba(0,0,0,0.35)]",
        interactive && "hover:-translate-y-0.5 hover:border-accent-primary/35 hover:shadow-[0_10px_28px_-10px_rgba(59,130,246,0.18)]",
        className,
      )}
    >
      {children}
    </section>
  );
}

export function EmptyState({
  text,
  icon,
  action,
  compact,
}: {
  text: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  compact?: boolean;
}) {
  const reduced = useReducedMotion();
  return (
    <div className={cn("flex flex-col items-center justify-center text-center", compact ? "py-7" : "py-12")}>
      <motion.div
        animate={reduced ? undefined : { y: [0, -4, 0] }}
        transition={{ duration: 3.2, repeat: Infinity, ease: "easeInOut" }}
        className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-app-border/70 bg-gradient-to-br from-accent-primary/12 via-app-hover/80 to-emerald-500/12 text-accent-primary shadow-sm"
        aria-hidden
      >
        {icon ?? <Sparkles size={20} />}
      </motion.div>
      <p className="max-w-xs text-sm text-tx-secondary">{text}</p>
      {action && <div className="mt-3.5">{action}</div>}
    </div>
  );
}
