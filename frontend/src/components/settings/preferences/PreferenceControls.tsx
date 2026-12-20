import React, { useId, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, ChevronLeft, ChevronRight, Cloud, Loader2, MonitorSmartphone, ShieldCheck, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";

/** Where a setting is stored: the account (synced), this device only, or the server (administrators). */
export type PreferenceScope = "account" | "device" | "admin";

export type CategoryTileTone = "sky" | "emerald" | "violet" | "amber";

const TILE_TONES: Record<CategoryTileTone, { icon: string; hover: string; badge: string }> = {
  sky: {
    icon: "bg-gradient-to-br from-sky-500/18 via-cyan-400/14 to-indigo-500/18 text-sky-600 ring-sky-500/20 dark:text-sky-300",
    hover: "hover:border-sky-400/45",
    badge: "bg-sky-500/12 text-sky-700 ring-sky-500/20 dark:text-sky-300",
  },
  emerald: {
    icon: "bg-gradient-to-br from-emerald-500/18 via-teal-400/14 to-cyan-500/18 text-emerald-600 ring-emerald-500/20 dark:text-emerald-300",
    hover: "hover:border-emerald-400/45",
    badge: "bg-emerald-500/12 text-emerald-700 ring-emerald-500/20 dark:text-emerald-300",
  },
  violet: {
    icon: "bg-gradient-to-br from-violet-500/18 via-purple-400/14 to-fuchsia-500/18 text-violet-600 ring-violet-500/20 dark:text-violet-300",
    hover: "hover:border-violet-400/45",
    badge: "bg-violet-500/12 text-violet-700 ring-violet-500/20 dark:text-violet-300",
  },
  amber: {
    icon: "bg-gradient-to-br from-amber-500/18 via-orange-400/14 to-rose-500/14 text-amber-600 ring-amber-500/20 dark:text-amber-300",
    hover: "hover:border-amber-400/45",
    badge: "bg-amber-500/12 text-amber-700 ring-amber-500/20 dark:text-amber-300",
  },
};

const SCOPE_COPY: Record<PreferenceScope, { label: string; hint: string; icon: LucideIcon; tone: string }> = {
  account: {
    label: "preferences.scope.account",
    hint: "preferences.scope.accountHint",
    icon: Cloud,
    tone: "bg-indigo-500/10 text-indigo-600 ring-1 ring-indigo-500/20 dark:bg-indigo-400/14 dark:text-indigo-300",
  },
  device: {
    label: "preferences.scope.device",
    hint: "preferences.scope.deviceHint",
    icon: MonitorSmartphone,
    tone: "bg-sky-500/12 text-sky-700 ring-1 ring-sky-500/20 dark:bg-sky-400/14 dark:text-sky-300",
  },
  admin: {
    label: "preferences.scope.admin",
    hint: "preferences.scope.adminHint",
    icon: ShieldCheck,
    tone: "bg-amber-500/12 text-amber-700 ring-1 ring-amber-500/20 dark:bg-amber-400/14 dark:text-amber-300",
  },
};

export function ScopeBadge({ scope }: { scope: PreferenceScope }) {
  const { t } = useTranslation();
  const copy = SCOPE_COPY[scope];
  const Icon = copy.icon;
  return (
    <span
      data-preference-scope={scope}
      title={t(copy.hint)}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium leading-none",
        copy.tone,
      )}
    >
      <Icon size={11} aria-hidden="true" />
      {t(copy.label)}
    </span>
  );
}

const rowHover = "transition-colors duration-150 hover:bg-app-hover/55";
const rowFocus = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-primary/50";

export function PreferenceGroup({
  title,
  scope,
  footer,
  children,
}: {
  title?: string;
  scope?: PreferenceScope;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={title ? headingId : undefined} className="space-y-2">
      {(title || scope) && (
        <div className="flex min-h-5 items-center justify-between gap-3 px-1">
          {title ? (
            <h4 id={headingId} className="text-xs font-semibold tracking-tight text-tx-secondary">{title}</h4>
          ) : <span />}
          {scope && <ScopeBadge scope={scope} />}
        </div>
      )}
      <div className="divide-y divide-app-border/60 overflow-hidden rounded-2xl border border-app-border/80 bg-app-elevated/85 shadow-xs backdrop-blur-sm">
        {children}
      </div>
      {footer && <p className="px-1.5 text-[11px] leading-5 text-tx-tertiary">{footer}</p>}
    </section>
  );
}

export function PreferenceSubSectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-app-surface/70 px-4 py-1.5 text-[10px] font-semibold tracking-wider text-tx-tertiary">
      {children}
    </div>
  );
}

function RowText({
  titleId,
  descriptionId,
  title,
  description,
  scope,
  busy,
}: {
  titleId: string;
  descriptionId: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  scope?: PreferenceScope;
  busy?: boolean;
}) {
  return (
    <span className="block min-w-0 flex-1">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span id={titleId} className="text-xs font-semibold text-tx-primary sm:text-[13px]">{title}</span>
        {scope && <ScopeBadge scope={scope} />}
        {busy && <Loader2 size={12} className="animate-spin text-accent-primary" aria-hidden="true" />}
      </span>
      {description && (
        <span id={descriptionId} className="mt-0.5 block text-[11px] leading-relaxed text-tx-secondary">
          {description}
        </span>
      )}
    </span>
  );
}

interface RowBaseProps {
  /** Search target: matches `data-preference-id`. */
  anchorId?: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Per-row scope, only when it differs from the group's scope. */
  scope?: PreferenceScope;
}

/** The whole row toggles the switch; the switch keeps native checkbox keyboard behavior. */
export function SwitchRow({
  anchorId,
  title,
  description,
  scope,
  checked,
  onChange,
  disabled,
  busy,
}: RowBaseProps & {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const inactive = disabled || busy;
  return (
    <label
      data-preference-id={anchorId}
      className={cn(
        "group/switch flex min-h-[3.25rem] items-center gap-3.5 px-4 py-2.5",
        inactive ? "cursor-not-allowed" : cn("cursor-pointer", rowHover),
        disabled && "opacity-60",
      )}
    >
      <RowText titleId={titleId} descriptionId={descriptionId} title={title} description={description} scope={scope} busy={busy} />
      <span className="relative inline-flex shrink-0 items-center">
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          disabled={inactive}
          aria-labelledby={titleId}
          aria-describedby={description ? descriptionId : undefined}
          onChange={(event) => onChange(event.target.checked)}
          className="peer sr-only"
        />
        <span className="h-6 w-11 rounded-full bg-app-border/90 transition-all duration-200 peer-checked:bg-gradient-to-r peer-checked:from-sky-500 peer-checked:to-indigo-500 peer-checked:shadow-xs peer-checked:shadow-sky-500/25 peer-focus-visible:ring-2 peer-focus-visible:ring-accent-primary peer-focus-visible:ring-offset-1" />
        <span className="pointer-events-none absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.34,1.56,0.64,1)] group-active/switch:scale-90 peer-checked:translate-x-5 motion-reduce:transition-none" />
      </span>
    </label>
  );
}

export interface ChoiceOption<T extends string> {
  value: T;
  label: string;
}

/** Single choice with radio semantics: Tab enters the group, arrow keys move and select. */
function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  labelledBy,
  describedBy,
}: {
  value: T;
  options: ReadonlyArray<ChoiceOption<T>>;
  onChange: (value: T) => void;
  labelledBy?: string;
  describedBy?: string;
}) {
  const pillId = useId();
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));

  const selectAt = (index: number) => {
    const wrapped = (index + options.length) % options.length;
    onChange(options[wrapped].value);
    buttons.current[wrapped]?.focus();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const moves: Record<string, number> = {
      ArrowRight: index + 1,
      ArrowDown: index + 1,
      ArrowLeft: index - 1,
      ArrowUp: index - 1,
      Home: 0,
      End: options.length - 1,
    };
    if (!(event.key in moves)) return;
    event.preventDefault();
    selectAt(moves[event.key]);
  };

  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      className="grid shrink-0 auto-cols-fr grid-flow-col gap-1 rounded-xl border border-app-border/75 bg-app-surface/90 p-1 max-sm:w-full"
    >
      {options.map((option, index) => {
        const selected = index === selectedIndex;
        return (
          <button
            key={option.value}
            ref={(element) => { buttons.current[index] = element; }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={cn(
              "relative min-h-7 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition-colors active:scale-95",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/50",
              selected ? "font-semibold text-accent-primary" : "text-tx-secondary hover:text-tx-primary",
            )}
          >
            {selected && (
              <motion.span
                layoutId={`pref-seg-pill-${pillId}`}
                transition={{ type: "spring", stiffness: 420, damping: 30 }}
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 rounded-lg bg-app-elevated shadow-xs ring-1 ring-app-border/75"
              />
            )}
            <span className="relative z-10">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function SegmentedRow<T extends string>({
  anchorId,
  title,
  description,
  scope,
  value,
  options,
  onChange,
}: RowBaseProps & {
  value: T;
  options: ReadonlyArray<ChoiceOption<T>>;
  onChange: (value: T) => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  return (
    <div data-preference-id={anchorId} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
      <RowText titleId={titleId} descriptionId={descriptionId} title={title} description={description} scope={scope} />
      <SegmentedControl
        value={value}
        options={options}
        onChange={onChange}
        labelledBy={titleId}
        describedBy={description ? descriptionId : undefined}
      />
    </div>
  );
}

/** Used when the options are too long for a segmented control. */
export function SelectRow<T extends string>({
  anchorId,
  title,
  description,
  scope,
  value,
  options,
  onChange,
}: RowBaseProps & {
  value: T;
  options: ReadonlyArray<ChoiceOption<T>>;
  onChange: (value: T) => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  return (
    <div data-preference-id={anchorId} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
      <RowText titleId={titleId} descriptionId={descriptionId} title={title} description={description} scope={scope} />
      <div className="relative shrink-0 max-sm:w-full">
        <select
          value={value}
          aria-labelledby={titleId}
          aria-describedby={description ? descriptionId : undefined}
          onChange={(event) => onChange(event.target.value as T)}
          className={cn(
            "h-8 w-full cursor-pointer appearance-none rounded-xl border border-app-border/80 bg-app-surface pl-3 pr-8 text-xs font-medium text-tx-primary outline-none transition-all sm:w-auto sm:min-w-[9.5rem]",
            "hover:border-accent-primary/40 focus-visible:border-accent-primary focus-visible:ring-2 focus-visible:ring-accent-primary/20",
          )}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
        <ChevronDown size={13} aria-hidden="true" className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-tx-tertiary" />
      </div>
    </div>
  );
}

/** A playful Bento tile for top-level category navigation on Preferences Home. */
export function CategoryTile({
  anchorId,
  icon: Icon,
  tone = "sky",
  title,
  description,
  trailing,
  onClick,
}: {
  anchorId: string;
  icon: LucideIcon;
  tone?: CategoryTileTone;
  title: React.ReactNode;
  description?: React.ReactNode;
  trailing?: React.ReactNode;
  onClick: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const trailingId = useId();
  const palette = TILE_TONES[tone];
  const describedBy = [description ? descriptionId : "", trailing ? trailingId : ""].filter(Boolean).join(" ");

  return (
    <motion.button
      type="button"
      data-preference-id={anchorId}
      onClick={onClick}
      aria-labelledby={titleId}
      aria-describedby={describedBy || undefined}
      whileHover={{ y: -2 }}
      whileTap={{ scale: 0.98 }}
      transition={{ duration: 0.14 }}
      className={cn(
        "group relative flex w-full items-start gap-3 rounded-2xl border border-app-border/80 bg-app-elevated/85 p-3.5 text-left shadow-xs backdrop-blur-sm transition-colors",
        palette.hover,
        "hover:bg-app-elevated",
        rowFocus,
      )}
    >
      <span
        className={cn(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ring-1 transition-transform duration-200 group-hover:-rotate-6 group-hover:scale-108 motion-reduce:transition-none",
          palette.icon,
        )}
      >
        <Icon size={16} aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span id={titleId} className="truncate text-xs font-bold text-tx-primary sm:text-[13px]">
            {title}
          </span>
          {trailing && (
            <span
              id={trailingId}
              className={cn(
                "ml-auto shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1",
                palette.badge,
              )}
            >
              {trailing}
            </span>
          )}
          <ChevronRight
            size={14}
            aria-hidden="true"
            className={cn(
              "shrink-0 text-tx-tertiary transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-tx-primary motion-reduce:transition-none",
              !trailing && "ml-auto",
            )}
          />
        </span>
        {description && (
          <span id={descriptionId} className="mt-1 block line-clamp-2 text-[11px] leading-relaxed text-tx-secondary">
            {description}
          </span>
        )}
      </span>
    </motion.button>
  );
}

/** A row that opens another page or settings tab. */
export function LinkRow({
  anchorId,
  icon: Icon,
  title,
  description,
  scope,
  trailing,
  onClick,
  onKeyDown,
  dataAttributes,
}: RowBaseProps & {
  icon?: LucideIcon;
  trailing?: React.ReactNode;
  onClick: () => void;
  onKeyDown?: React.KeyboardEventHandler<HTMLButtonElement>;
  dataAttributes?: Record<`data-${string}`, string>;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const trailingId = useId();
  const describedBy = [description ? descriptionId : "", trailing ? trailingId : ""].filter(Boolean).join(" ");
  return (
    <button
      type="button"
      data-preference-id={anchorId}
      onClick={onClick}
      onKeyDown={onKeyDown}
      aria-labelledby={titleId}
      aria-describedby={describedBy || undefined}
      className={cn("group flex min-h-[3.25rem] w-full items-center gap-3 px-4 py-2.5 text-left active:scale-[0.995]", rowHover, rowFocus)}
      {...dataAttributes}
    >
      {Icon && (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-sky-500/14 via-cyan-400/12 to-indigo-500/14 text-sky-600 ring-1 ring-sky-500/20 transition-transform duration-200 group-hover:-rotate-6 group-hover:scale-105 dark:text-sky-300 motion-reduce:transition-none">
          <Icon size={15} aria-hidden="true" />
        </span>
      )}
      <RowText titleId={titleId} descriptionId={descriptionId} title={title} description={description} scope={scope} />
      {trailing && (
        <span id={trailingId} className="shrink-0 rounded-full bg-accent-primary/10 px-2.5 py-0.5 text-[11px] font-semibold text-accent-primary">
          {trailing}
        </span>
      )}
      <ChevronRight size={15} aria-hidden="true" className="shrink-0 text-tx-tertiary transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-accent-primary motion-reduce:transition-none" />
    </button>
  );
}

/** Low-frequency options stay folded until needed. */
export function DisclosureRow({
  anchorId,
  title,
  summary,
  open,
  onOpenChange,
  children,
}: {
  anchorId?: string;
  title: string;
  summary?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}) {
  const panelId = useId();
  return (
    <div data-preference-id={anchorId}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => onOpenChange(!open)}
        className={cn("group flex min-h-[3.25rem] w-full items-center gap-3 px-4 py-2.5 text-left", rowHover, rowFocus)}
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-app-surface text-tx-secondary ring-1 ring-app-border/70 transition-transform duration-200 group-hover:-rotate-6 group-hover:text-accent-primary motion-reduce:transition-none">
          <SlidersHorizontal size={14} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-semibold text-tx-primary sm:text-[13px]">{title}</span>
          {summary && <span className="mt-0.5 block truncate text-[11px] text-tx-secondary">{summary}</span>}
        </span>
        <ChevronDown size={15} aria-hidden="true" className={cn("shrink-0 text-tx-tertiary transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180 text-accent-primary")} />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            id={panelId}
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="divide-y divide-app-border/60 border-t border-app-border/60 bg-app-surface/45">
              {children}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function SubpageHeader({
  title,
  description,
  icon: Icon,
  tone = "sky",
  scope,
  onBack,
  headingRef,
}: {
  title: string;
  description?: string;
  icon?: LucideIcon;
  tone?: CategoryTileTone;
  scope?: PreferenceScope;
  onBack: () => void;
  headingRef: React.Ref<HTMLHeadingElement>;
}) {
  const { t } = useTranslation();
  const palette = TILE_TONES[tone];
  return (
    <div className="space-y-2.5">
      <button
        type="button"
        onClick={onBack}
        aria-label={t("preferences.backLabel")}
        data-preferences-back=""
        className="group inline-flex min-h-7 items-center gap-1 rounded-full border border-app-border/75 bg-app-elevated/85 px-3 py-1 text-xs font-medium text-tx-secondary shadow-xs transition-all hover:border-accent-primary/35 hover:bg-app-surface hover:text-tx-primary active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/50"
      >
        <ChevronLeft size={14} aria-hidden="true" className="transition-transform duration-150 group-hover:-translate-x-0.5 motion-reduce:transition-none" />
        {t("preferences.back")}
      </button>
      <div className="flex items-start gap-3">
        {Icon && (
          <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ring-1", palette.icon)}>
            <Icon size={16} aria-hidden="true" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 ref={headingRef} tabIndex={-1} className="text-base font-bold tracking-tight text-tx-primary outline-none">{title}</h3>
            {scope && <ScopeBadge scope={scope} />}
          </div>
          {description && <p className="mt-0.5 text-xs leading-5 text-tx-secondary">{description}</p>}
        </div>
      </div>
    </div>
  );
}
