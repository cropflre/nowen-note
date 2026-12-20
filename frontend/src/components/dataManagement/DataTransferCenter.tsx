import { motion } from "framer-motion";
import { ArrowLeftRight, Download, Upload } from "lucide-react";
import { useTranslation } from "react-i18next";

export default function DataTransferCenter({ onImport, onExport }: { onImport: () => void; onExport: () => void }) {
  const { t } = useTranslation();
  return (
    <section className="group/card flex flex-col gap-3 rounded-2xl border border-app-border/80 bg-app-elevated/85 p-4 shadow-xs backdrop-blur-sm transition-colors hover:border-teal-400/40 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        <motion.span
          whileHover={{ rotate: [0, -10, 10, 0], scale: 1.08 }}
          transition={{ duration: 0.4 }}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-500/20 via-sky-400/18 to-indigo-500/20 text-teal-600 shadow-xs ring-1 ring-teal-500/20 dark:text-teal-300"
        >
          <ArrowLeftRight size={17} />
        </motion.span>
        <div className="min-w-0">
          <h4 className="text-sm font-bold text-tx-primary">{t("dataManager.overview.transfer")}</h4>
          <p className="mt-0.5 text-xs text-tx-secondary">{t("dataManager.overview.transferHint")}</p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <motion.button
          type="button"
          whileHover={{ y: -1 }}
          whileTap={{ scale: 0.97 }}
          transition={{ duration: 0.12 }}
          onClick={onImport}
          className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-500/15 dark:text-emerald-300"
        >
          <Upload size={14} />{t("migration.title")}
        </motion.button>
        <motion.button
          type="button"
          whileHover={{ y: -1 }}
          whileTap={{ scale: 0.97 }}
          transition={{ duration: 0.12 }}
          onClick={onExport}
          className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border border-app-border/80 bg-app-surface px-3.5 py-2 text-xs font-semibold text-tx-primary transition-colors hover:border-teal-400/50 hover:text-teal-600 dark:hover:text-teal-300"
        >
          <Download size={14} />{t("dataManager.overview.export")}
        </motion.button>
      </div>
    </section>
  );
}
