import type { ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, Settings } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

export default function AdvancedDataManagement({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="advanced-data-management"
        onClick={onToggle}
        className="group flex w-full items-center gap-3 rounded-2xl border border-app-border/80 bg-app-elevated/75 px-4 py-3 text-left shadow-xs backdrop-blur-sm transition-all duration-150 hover:border-emerald-400/45 hover:bg-app-elevated active:scale-[0.995] motion-reduce:transition-none"
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-app-surface text-tx-secondary ring-1 ring-app-border/70 transition-transform duration-300 group-hover:rotate-45 group-hover:text-emerald-600 dark:group-hover:text-emerald-300 motion-reduce:transition-none">
          <Settings size={15} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-bold text-tx-primary">{t("dataManager.overview.advanced")}</span>
          <span className="mt-0.5 block truncate text-[11px] text-tx-secondary">{t("dataManager.overview.advancedHint")}</span>
        </span>
        <span className="inline-flex items-center gap-1 rounded-full bg-app-surface/90 px-2.5 py-0.5 text-[11px] font-medium text-tx-secondary ring-1 ring-app-border/70">
          {open ? t("coreUiI18n.collapse") : t("coreUiI18n.expand")}
          <ChevronDown
            size={13}
            className={cn("transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")}
          />
        </span>
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            id="advanced-data-management"
            key="advanced-body"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="space-y-3 rounded-2xl border border-app-border/80 bg-app-elevated/70 p-4 shadow-xs backdrop-blur-sm"
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
