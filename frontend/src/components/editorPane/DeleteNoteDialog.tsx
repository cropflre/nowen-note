import { motion, AnimatePresence } from "framer-motion";
import { Trash2 } from "lucide-react";
import type { TFunction } from "i18next";
import type { Setter } from "./types";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

interface DeleteNoteDialogProps {
  showDeleteConfirm: boolean;
  setShowDeleteConfirm: Setter<boolean>;
  t: TFunction;
  moveToTrash: () => Promise<void>;
}

export function DeleteNoteDialog({ showDeleteConfirm, setShowDeleteConfirm, t, moveToTrash }: DeleteNoteDialogProps) {
  return (
    <AnimatePresence>
      {showDeleteConfirm && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm"
          onClick={() => setShowDeleteConfirm(false)}
        >
          <MobileBackClose onBack={() => setShowDeleteConfirm(false)} />
          <motion.div
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.95, opacity: 0 }}
            className="bg-app-surface border border-app-border rounded-xl shadow-2xl p-6 max-w-sm mx-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 mb-3">
              <div className="w-10 h-10 rounded-full bg-red-500/10 flex items-center justify-center">
                <Trash2 size={18} className="text-red-500" />
              </div>
              <h3 className="text-base font-semibold text-tx-primary">{t('sidebar.deleteNoteTitle')}</h3>
            </div>
            <p className="text-sm text-tx-secondary mb-5">{t('sidebar.deleteNoteConfirm')}</p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowDeleteConfirm(false)}
                className="px-4 py-2 text-sm rounded-lg bg-app-hover text-tx-secondary hover:bg-app-active transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={() => {
                  setShowDeleteConfirm(false);
                  moveToTrash();
                }}
                className="px-4 py-2 text-sm rounded-lg bg-red-500 text-white hover:bg-red-600 transition-colors"
              >
                {t('sidebar.confirmDeleteNote')}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
