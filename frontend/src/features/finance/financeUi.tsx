import React, { createContext, useCallback, useContext, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Sparkles, X } from "lucide-react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useVisibleViewport } from "@/hooks/useVisibleViewport";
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

const MODAL_FOCUS_SCROLL_MARGIN_PX = 20;

export function alignFocusedFieldInScrollContainer(
  container: HTMLElement | null,
  target: HTMLElement | null,
  marginPx = MODAL_FOCUS_SCROLL_MARGIN_PX,
): boolean {
  if (!container || !target || !container.contains(target)) return false;
  const containerRect = container.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  if (containerRect.height <= 0 || targetRect.height <= 0) return false;

  const safeMargin = Math.min(marginPx, Math.floor(containerRect.height * 0.2));
  const minVisibleTop = containerRect.top + safeMargin;
  const maxVisibleBottom = containerRect.bottom - safeMargin;

  if (targetRect.bottom > maxVisibleBottom) {
    container.scrollTop += targetRect.bottom - maxVisibleBottom;
    return true;
  }
  if (targetRect.top < minVisibleTop) {
    container.scrollTop = Math.max(0, container.scrollTop - (minVisibleTop - targetRect.top));
    return true;
  }
  return false;
}

function isEditableFormControl(node: EventTarget | null): node is HTMLElement {
  if (!(node instanceof HTMLElement)) return false;
  if (node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement) return true;
  if (node instanceof HTMLInputElement) {
    return !["checkbox", "radio", "button", "submit", "reset", "hidden"].includes(node.type);
  }
  return node.isContentEditable;
}

export function Modal({
  open,
  title,
  headerContent,
  headerAction,
  closePosition = "right",
  topGlowClassName,
  onClose,
  children,
  footer,
  hideFooterOnKeyboard = false,
  wide,
}: {
  open: boolean;
  title: string;
  headerContent?: React.ReactNode;
  headerAction?: React.ReactNode;
  closePosition?: "left" | "right";
  topGlowClassName?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  hideFooterOnKeyboard?: boolean;
  wide?: boolean;
}) {
  const { t } = useTranslation();
  const viewport = useVisibleViewport(open);
  const bodyRef = useRef<HTMLDivElement>(null);
  const alignTimersRef = useRef<number[]>([]);

  const isKeyboardOpen = open && typeof document !== "undefined" && (
    document.documentElement.dataset.keyboard === "open"
    || (viewport.height > 0 && window.innerHeight - viewport.height > 120)
  );

  const clearAlignTimers = useCallback(() => {
    for (const timer of alignTimersRef.current) window.clearTimeout(timer);
    alignTimersRef.current = [];
  }, []);

  const scheduleFocusedFieldAlignment = useCallback((candidate?: HTMLElement | null) => {
    clearAlignTimers();
    const run = () => {
      const active = candidate && candidate.isConnected ? candidate : document.activeElement;
      if (!isEditableFormControl(active)) return;
      alignFocusedFieldInScrollContainer(bodyRef.current, active);
    };
    window.requestAnimationFrame(run);
    // Android 输入法（如数字键盘切中文拼音键盘）高度动画通常在 120~340ms 内完成，做二次校准。
    alignTimersRef.current = [
      window.setTimeout(run, 160),
      window.setTimeout(run, 340),
    ];
  }, [clearAlignTimers]);

  useEffect(() => {
    if (!open) {
      clearAlignTimers();
      return;
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      clearAlignTimers();
    };
  }, [clearAlignTimers, onClose, open]);

  useEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    if (isEditableFormControl(active) && bodyRef.current?.contains(active)) {
      scheduleFocusedFieldAlignment(active);
    }
  }, [open, scheduleFocusedFieldAlignment, viewport.height, viewport.top]);

  const closeButton = (
    <button
      type="button"
      onClick={onClose}
      aria-label={t("finance.common.close")}
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
    >
      <X size={16} />
    </button>
  );

  const showFooter = Boolean(footer) && !(hideFooterOnKeyboard && isKeyboardOpen);

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="finance-modal-backdrop"
          {...overlayMotion}
          aria-hidden="true"
          className="fixed inset-0 z-[100] bg-black/40 backdrop-blur-[2px]"
          onMouseDown={onClose}
        />
      )}
      {open && (
        <motion.div
          key="finance-modal-viewport"
          {...overlayMotion}
          data-finance-modal-viewport=""
          data-keyboard-open={isKeyboardOpen ? "true" : "false"}
          className="fixed z-[101] flex items-end justify-center pt-[calc(var(--safe-area-top,0px)+8px)] sm:items-center sm:p-4"
          style={{
            top: viewport.top,
            left: viewport.left,
            width: viewport.width,
            height: viewport.height,
          }}
          onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
        >
          <MobileBackClose onBack={onClose} />
          <motion.div
            {...dialogMotion}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            className={cn(
              "relative flex w-full flex-col overflow-hidden rounded-t-[26px] border border-app-border/80 bg-app-elevated shadow-2xl sm:rounded-[26px]",
              isKeyboardOpen ? "max-h-full" : "max-h-[92%] sm:max-h-[92dvh]",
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
            <div
              data-finance-modal-header=""
              className="relative z-10 flex shrink-0 items-center justify-between gap-2 border-b border-app-border/60 px-4 py-2.5 sm:px-5 sm:py-3"
            >
              {closePosition === "left" ? (
                <>
                  {closeButton}
                  <div className="flex min-w-0 flex-1 items-center justify-center">
                    {headerContent ?? <h2 className="truncate text-sm font-semibold text-tx-primary">{title}</h2>}
                  </div>
                  {headerAction ? (
                    <div className="flex shrink-0 items-center">{headerAction}</div>
                  ) : (
                    <span aria-hidden className="h-8 w-8 shrink-0" />
                  )}
                </>
              ) : (
                <>
                  <div className="flex min-w-0 flex-1 items-center">
                    {headerContent ?? <h2 className="truncate text-sm font-semibold text-tx-primary">{title}</h2>}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {headerAction}
                    {closeButton}
                  </div>
                </>
              )}
            </div>
            <div
              ref={bodyRef}
              data-finance-modal-body=""
              onFocusCapture={(event) => {
                if (isEditableFormControl(event.target)) {
                  scheduleFocusedFieldAlignment(event.target);
                }
              }}
              className={cn(
                "relative z-10 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3.5 sm:px-5 sm:py-4",
                isKeyboardOpen && "pb-6",
              )}
              style={!showFooter ? {
                paddingBottom: isKeyboardOpen
                  ? "20px"
                  : "calc(var(--safe-area-bottom, 0px) + 16px)",
              } : undefined}
            >
              {children}
            </div>
            {showFooter && (
              <div
                data-finance-modal-footer=""
                className="relative z-10 flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-app-border/60 bg-app-surface/50 px-4 py-2.5 sm:px-5 sm:py-3"
                style={{
                  paddingBottom: isKeyboardOpen
                    ? "10px"
                    : "calc(var(--safe-area-bottom, 0px) + 12px)",
                }}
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
