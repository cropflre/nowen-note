import type { ReactNode } from "react";
import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export interface CollapsibleCardProps {
  icon: ReactNode;
  iconClassName?: string;
  title: ReactNode;
  subtitle?: ReactNode;
  badge?: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  tone?: "default" | "danger";
  className?: string;
  contentClassName?: string;
  children: ReactNode;
}

export default function CollapsibleCard({
  icon,
  iconClassName,
  title,
  subtitle,
  badge,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  tone = "default",
  className,
  contentClassName,
  children,
}: CollapsibleCardProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;

  const toggle = () => {
    const next = !open;
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };

  return (
    <div
      className={cn(
        "overflow-hidden rounded-2xl border transition-colors duration-200",
        tone === "danger"
          ? "border-dashed border-rose-400/45 bg-rose-500/[0.04]"
          : "border-app-border/75 bg-app-surface/75 hover:border-app-border",
        className,
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className={cn(
          "group flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-transform duration-100 active:scale-[0.995] motion-reduce:transition-none",
          tone === "danger" ? "hover:bg-rose-500/[0.05]" : "hover:bg-app-hover/50",
        )}
      >
        <span
          className={cn(
            "flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ring-1 transition-transform duration-200 group-hover:-rotate-6 group-hover:scale-105 motion-reduce:transition-none",
            iconClassName
              ?? (tone === "danger"
                ? "bg-rose-500/12 text-rose-500 ring-rose-500/20"
                : "bg-app-elevated text-tx-secondary ring-app-border/70"),
          )}
        >
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              "block text-xs font-semibold",
              tone === "danger" ? "text-rose-600 dark:text-rose-400" : "text-tx-primary",
            )}
          >
            {title}
          </span>
          {subtitle && (
            <span className="mt-0.5 block truncate text-[11px] text-tx-secondary">
              {subtitle}
            </span>
          )}
        </span>
        {badge && <span className="shrink-0">{badge}</span>}
        <ChevronDown
          size={15}
          className={cn(
            "shrink-0 text-tx-tertiary transition-transform duration-200 motion-reduce:transition-none",
            open && "rotate-180 text-tx-primary",
          )}
        />
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="body"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div
              className={cn(
                "border-t px-3.5 py-3",
                tone === "danger" ? "border-rose-400/25" : "border-app-border/60",
                contentClassName,
              )}
            >
              {children}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
