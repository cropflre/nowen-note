import React from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X, ListTree } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useHeadings, type HeadingsStore } from "./headingsStore";
import { cn } from "@/lib/utils";
import type { TFunction } from "i18next";
import type { Setter } from "./types";

interface MobileOutlinePanelProps {
  showMobileOutline: boolean;
  t: TFunction;
  setShowMobileOutline: Setter<boolean>;
  headingsStore: HeadingsStore;
  scrollToRef: React.MutableRefObject<((pos: number) => void) | null>;
}

export function MobileOutlinePanel({ showMobileOutline, t, setShowMobileOutline, headingsStore, scrollToRef }: MobileOutlinePanelProps) {
  return (
    <AnimatePresence>
      {showMobileOutline && (
        <motion.div
          initial={{ x: '100%' }}
          animate={{ x: 0 }}
          exit={{ x: '100%' }}
          transition={{ type: "spring", damping: 25, stiffness: 300 }}
          className="fixed inset-0 z-40 bg-app-surface flex flex-col md:hidden"
          style={{ paddingTop: 'var(--safe-area-top)' }}
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-app-border">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-tx-primary">
              <ListTree size={16} className="text-accent-primary" />
              <span>{t('editor.outline')}</span>
            </div>
            <button
              onClick={() => setShowMobileOutline(false)}
              className="p-1.5 rounded-md hover:bg-app-hover text-tx-secondary transition-colors"
            >
              <X size={18} />
            </button>
          </div>
          <ScrollArea className="flex-1">
            <div className="py-2 px-2">
              <MobileHeadingList headingsStore={headingsStore} t={t} onSelect={(pos) => {
                scrollToRef.current?.(pos);
                setShowMobileOutline(false);
              }} />
            </div>
          </ScrollArea>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** 单独成一个组件：面板没打开时不跟着标题变化重画。 */
function MobileHeadingList({ headingsStore, t, onSelect }: { headingsStore: HeadingsStore; t: TFunction; onSelect: (pos: number) => void }) {
  const headings = useHeadings(headingsStore);
  if (headings.length === 0) {
    return (
      <div className="px-3 py-12 text-center">
        <p className="text-sm text-tx-tertiary">{t('editor.noHeadings')}</p>
        <p className="text-xs text-tx-tertiary mt-1">{t('editor.noHeadingsHint')}</p>
      </div>
    );
  }
  return headings.map((h) => (
    <button
      key={h.id}
      onClick={() => onSelect(h.pos)}
      className={cn(
        "w-full text-left px-4 py-2.5 text-sm transition-colors active:bg-app-hover rounded-lg",
        h.level === 1 && "font-medium text-tx-primary",
        h.level === 2 && "text-tx-secondary",
        h.level === 3 && "text-tx-tertiary",
      )}
      style={{ paddingLeft: `${(h.level - 1) * 16 + 16}px` }}
    >
      <span className={cn(
        "inline-block w-2 h-2 rounded-full mr-2.5 shrink-0 align-middle",
        h.level === 1 && "bg-accent-primary",
        h.level === 2 && "bg-accent-primary/50",
        h.level === 3 && "bg-tx-tertiary/50",
      )} />
      {h.text || t('editor.untitled')}
    </button>
  ));
}
