import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronRight, Loader2, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Modal } from "@/features/finance/financeUi";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import type { InlineDiffSegment } from "@/lib/editorCopilot";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";
import { popoverMotion } from "@/lib/motion";
import type { LintLevel, LintSeverity } from "@/lib/novelEngine";
import { cn } from "@/lib/utils";

export { Field } from "@/features/finance/financeUi";

export const inputClass =
  "w-full rounded-xl border border-app-border/80 bg-app-bg/60 px-3 py-2 text-[13px] leading-5 text-tx-primary placeholder:text-tx-tertiary transition-colors focus:border-accent-primary focus:outline-none focus:ring-2 focus:ring-accent-primary/20 disabled:opacity-60 max-md:min-h-10 max-md:text-base";

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/50";

export const LEVEL_TONE: Record<LintLevel, string> = {
  green: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  yellow: "bg-amber-500/14 text-amber-700 dark:text-amber-300",
  red: "bg-red-500/12 text-red-600 dark:text-red-300",
};

export const SEVERITY_DOT: Record<LintSeverity, string> = {
  HIGH: "bg-red-500",
  MEDIUM: "bg-amber-500",
  LOW: "bg-sky-500",
};

/** 卡片里的小按钮；触屏下放大到好点的尺寸 */
export function MiniButton({
  tone = "default",
  busy,
  className,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: "default" | "primary" | "danger"; busy?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      disabled={props.disabled || busy}
      className={cn(
        "inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 max-md:h-10 max-md:px-3",
        focusRing,
        tone === "default" && "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
        tone === "primary" && "bg-accent-primary/10 text-accent-primary hover:bg-accent-primary/18",
        tone === "danger" && "text-red-600 hover:bg-red-500/10 dark:text-red-300",
        className,
      )}
    >
      {busy && <Loader2 size={12} className="animate-spin" />}
      {children}
    </button>
  );
}

export function Chip({
  active,
  count,
  children,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { active: boolean; count?: number }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      {...props}
      className={cn(
        "inline-flex h-6 max-w-full shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-45 max-md:h-9 max-md:px-3.5 max-md:text-xs",
        focusRing,
        active ? "bg-accent-primary/14 text-accent-primary" : "bg-app-hover/70 text-tx-secondary hover:text-tx-primary",
        className,
      )}
    >
      {children}
      {count !== undefined && <span className="tabular-nums opacity-70">{count}</span>}
    </button>
  );
}

/** 胶囊式分段切换 */
export function Tabs<T extends string>({
  value,
  items,
  label,
  onChange,
  className,
}: {
  value: T;
  items: ReadonlyArray<{ value: T; label: string; count?: number; tone?: string }>;
  label: string;
  onChange: (value: T) => void;
  className?: string;
}) {
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const index = items.findIndex((item) => item.value === value);
    const next = (index + step + items.length) % items.length;
    onChange(items[next].value);
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]")[next]?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={cn("flex gap-0.5 rounded-xl bg-app-hover/70 p-0.5", className)}
    >
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          role="tab"
          aria-selected={value === item.value}
          tabIndex={value === item.value ? 0 : -1}
          onClick={() => onChange(item.value)}
          className={cn(
            "flex h-7 min-w-0 flex-auto items-center justify-center gap-1 rounded-[10px] px-1.5 text-xs font-medium transition-colors max-md:h-10",
            focusRing,
            value === item.value ? "bg-app-surface text-tx-primary shadow-sm" : "text-tx-secondary hover:text-tx-primary",
          )}
        >
          <span className="truncate">{item.label}</span>
          {item.count !== undefined && item.count > 0 && (
            <span className={cn("rounded-full px-1.5 text-[10px] leading-4 tabular-nums", item.tone || "bg-app-hover text-tx-tertiary")}>
              {item.count > 99 ? "99+" : item.count}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/** 点开的小菜单：点外面或按 Esc 收起 */
export function Menu({
  label,
  trigger,
  triggerClassName,
  className,
  children,
}: {
  label: string;
  trigger: React.ReactNode;
  triggerClassName?: string;
  className?: string;
  children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useMobileBackClose(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open]);
  return (
    <div
      ref={root}
      className="relative min-w-0"
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        title={label}
        onClick={() => setOpen((value) => !value)}
        className={cn(focusRing, triggerClassName)}
      >
        {trigger}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            {...popoverMotion}
            role="menu"
            aria-label={label}
            className={cn(
              "absolute top-full z-20 mt-1 max-h-[60vh] w-64 overflow-y-auto rounded-2xl border border-app-border bg-app-elevated p-1.5 shadow-xl",
              className,
            )}
          >
            {children(() => setOpen(false))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function MenuItem({
  icon,
  checked,
  hint,
  danger,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: React.ReactNode;
  checked?: boolean;
  hint?: React.ReactNode;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={checked}
      {...props}
      className={cn(
        "flex min-h-8 w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[13px] transition-colors hover:bg-app-hover disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11",
        focusRing,
        danger ? "text-red-600 dark:text-red-300" : "text-tx-primary",
      )}
    >
      {icon && <span className="shrink-0 text-tx-tertiary">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="shrink-0 text-[11px] text-tx-tertiary">{hint}</span>}
      {checked && <Check size={14} className="shrink-0 text-accent-primary" />}
    </button>
  );
}

/** 复用财务弹窗的外壳，并让手机返回键先关弹窗、再关面板 */
export function Dialog(props: React.ComponentProps<typeof Modal>) {
  const { open, onClose } = props;
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    return registerMobileBackHandler("modal", () => {
      close.current();
      return true;
    });
  }, [open]);
  return <Modal {...props} />;
}

export function EmptyHint({ icon, children, action }: { icon?: React.ReactNode; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-10 text-center text-[13px] leading-6 text-tx-secondary">
      {icon && <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-app-hover text-tx-tertiary" aria-hidden>{icon}</span>}
      <div>{children}</div>
      {action}
    </div>
  );
}

/** 设定库卡片：平时只显示摘要，点开就地编辑；各卡片互不影响，填到一半不会被另一张顶掉 */
export function ItemCard({
  label,
  canEdit,
  summary,
  actions,
  children,
}: {
  label: string;
  canEdit: boolean;
  summary: React.ReactNode;
  actions?: React.ReactNode;
  children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-2xl bg-app-hover/45">
      <div className="flex items-center gap-1 pr-2">
        <button
          type="button"
          aria-label={label}
          aria-expanded={open}
          disabled={!canEdit}
          onClick={() => setOpen((value) => !value)}
          className={cn("min-w-0 flex-1 rounded-2xl px-3 py-2 text-left max-md:min-h-11", focusRing)}
        >
          {summary}
        </button>
        {actions}
      </div>
      {open && canEdit && children(() => setOpen(false))}
    </div>
  );
}

export function FormActions({ saving, disabled, onCancel, onRemove }: {
  saving: boolean;
  disabled: boolean;
  onCancel: () => void;
  onRemove?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-1.5 pt-1">
      {onRemove && (
        <MiniButton tone="danger" onClick={onRemove}>
          <Trash2 size={12} />
          {t("novelStudio.remove")}
        </MiniButton>
      )}
      <span className="flex-1" />
      <MiniButton onClick={onCancel}>{t("novelStudio.cancel")}</MiniButton>
      <Button type="submit" size="sm" className="h-7 max-md:h-10" disabled={disabled || saving}>
        {saving && <Loader2 size={12} className="mr-1 animate-spin" />}
        {t("novelStudio.save")}
      </Button>
    </div>
  );
}

/** 问题片段，命中的字加底色 */
function Snippet({ text, match }: { text: string; match: string }) {
  const index = match ? text.indexOf(match) : -1;
  if (index < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark className="rounded bg-amber-400/25 px-0.5 text-tx-primary">{match}</mark>
      {text.slice(index + match.length)}
    </>
  );
}

export interface IssueRowIssue {
  line: number;
  endLine?: number;
  severity: LintSeverity;
  match: string;
  snippet: string;
  advice: string;
}

/** 质检与对话指纹共用的问题条目：整块可点，点了就跳到原文 */
export function IssueRow({
  issue,
  label,
  onLocate,
  actions,
}: {
  issue: IssueRowIssue;
  label: string;
  onLocate: () => void;
  actions?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const position = issue.endLine && issue.endLine !== issue.line ? `${issue.line}–${issue.endLine}` : String(issue.line);
  return (
    <li className="group rounded-xl transition-colors focus-within:bg-app-hover/60 hover:bg-app-hover/60">
      <button type="button" onClick={onLocate} className={cn("block w-full rounded-xl px-2.5 pb-1 pt-2 text-left", focusRing)}>
        <span className="flex items-center gap-1.5 text-[11px] leading-4 text-tx-tertiary">
          <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", SEVERITY_DOT[issue.severity])} aria-hidden />
          <span className="font-medium text-tx-secondary">{label}</span>
          <span className="sr-only">{t(`novelStudio.severity.${issue.severity}`)}</span>
          <span className="ml-auto tabular-nums">{t("novelStudio.lineNumber", { line: position })}</span>
        </span>
        <span className="mt-1 line-clamp-2 break-words text-[13px] leading-5 text-tx-primary">
          <Snippet text={issue.snippet} match={issue.match} />
        </span>
        <span className="mt-0.5 block break-words text-xs leading-5 text-tx-tertiary">{issue.advice}</span>
      </button>
      {actions && <div className="flex flex-wrap justify-end gap-1 px-1.5 pb-1.5">{actions}</div>}
    </li>
  );
}

/** 红删绿增的行内对比 */
export function DiffText({ segments, className }: { segments: readonly InlineDiffSegment[]; className?: string }) {
  return (
    <div className={cn("whitespace-pre-wrap break-words text-[13px] leading-6 text-tx-primary", className)}>
      {segments.map((segment, index) => {
        if (segment.type === "equal") return <span key={index}>{segment.text}</span>;
        return segment.type === "del"
          ? <del key={index} className="rounded bg-red-500/14 text-red-700 dark:text-red-300">{segment.text}</del>
          : <ins key={index} className="rounded bg-emerald-500/16 text-emerald-800 no-underline dark:text-emerald-200">{segment.text}</ins>;
      })}
    </div>
  );
}

/** 折叠区 */
export function Disclosure({ title, hint, children, defaultOpen }: {
  title: React.ReactNode;
  hint?: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  return (
    <details className="group/details rounded-xl bg-app-hover/45" open={defaultOpen}>
      <summary className={cn("flex min-h-9 cursor-pointer select-none list-none items-center gap-2 rounded-xl px-3 text-xs font-medium text-tx-secondary hover:text-tx-primary max-md:min-h-11 [&::-webkit-details-marker]:hidden", focusRing)}>
        <ChevronRight size={13} className="shrink-0 text-tx-tertiary transition-transform group-open/details:rotate-90" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {hint && <span className="shrink-0 font-normal text-tx-tertiary">{hint}</span>}
      </summary>
      <div className="space-y-2.5 px-3 pb-3 pt-1">{children}</div>
    </details>
  );
}
