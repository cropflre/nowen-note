import { useEffect } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import { ChevronRight, X, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";

/* ===== AI 批量归类确认面板 =====
 * 用途：批量 "AI 归类" 按钮扫描出建议后，弹此面板让用户人工确认是否执行移动。
 * 设计要点：
 *   - 只读展示「笔记标题 → 目标笔记本（置信度）」；原笔记本也标出，方便对照；
 *   - 每行一个 checkbox，默认全部勾选；支持一键全选/取消；
 *   - 点"确认移动"才真的调接口，点"取消"丢弃整个计划；
 *   - plan=null 时不渲染，避免空弹窗。
 */
export function AiClassifyConfirmModal({
  plan,
  onCancel,
  onToggle,
  onToggleAll,
  onConfirm,
}: {
  plan: Array<{
    noteId: string;
    noteTitle: string;
    fromNotebookName: string;
    toNotebookName: string;
    toPath?: string;
    confidence: number;
    checked: boolean;
  }> | null;
  onCancel: () => void;
  onToggle: (noteId: string) => void;
  onToggleAll: (checked: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const open = !!plan;
  useMobileBackClose(open, onCancel);
  // ESC 关闭
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onCancel]);

  // 面板没弹出时组件也挂着，提前返回必须放在所有钩子之后，否则一弹出就报错。
  if (!plan) return null;
  const checkedCount = plan.filter((p) => p.checked).length;
  const allChecked = checkedCount === plan.length;

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm" onClick={onCancel}>
      <motion.div
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.96 }}
        transition={{ duration: 0.15 }}
        className="w-full max-w-lg max-h-[80vh] flex flex-col bg-app-surface rounded-xl shadow-2xl border border-app-border overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="px-4 py-3 border-b border-app-border flex items-center gap-2">
          <Sparkles size={16} className="text-violet-500" />
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold text-tx-primary">
              {t('noteList.bulkAiClassifyConfirmTitle') || "AI 归类建议确认"}
            </div>
            <div className="text-[11px] text-tx-tertiary mt-0.5">
              {t('noteList.bulkAiClassifyConfirmSubtitle', { count: plan.length })
                || `共 ${plan.length} 条建议，取消勾选即可跳过，点击确认后才会移动`}
            </div>
          </div>
          <button
            className="p-1 rounded-md hover:bg-app-hover text-tx-tertiary"
            onClick={onCancel}
            aria-label="close"
          >
            <X size={16} />
          </button>
        </div>

        {/* 全选行 */}
        <div className="px-4 py-2 border-b border-app-border flex items-center gap-2 bg-app-surface/50">
          <input
            type="checkbox"
            checked={allChecked}
            // indeterminate 只能通过 ref 设置；这里简化不做三态视觉，功能上 toggleAll 够用
            onChange={(e) => onToggleAll(e.target.checked)}
            className="cursor-pointer"
          />
          <span className="text-xs text-tx-secondary">
            {allChecked
              ? (t('noteList.bulkAiClassifyUnselectAll') || "取消全选")
              : (t('noteList.bulkAiClassifySelectAll') || "全选")}
          </span>
          <span className="ml-auto text-[11px] text-tx-tertiary tabular-nums">
            {checkedCount}/{plan.length}
          </span>
        </div>

        {/* 列表 */}
        <div className="flex-1 overflow-auto">
          {plan.map((item) => (
            <label
              key={item.noteId}
              className="flex items-start gap-2 px-4 py-2.5 border-b border-app-border/50 hover:bg-app-hover cursor-pointer"
            >
              <input
                type="checkbox"
                checked={item.checked}
                onChange={() => onToggle(item.noteId)}
                className="mt-0.5 cursor-pointer"
              />
              <div className="flex-1 min-w-0">
                <div className="text-[13px] text-tx-primary truncate">
                  {item.noteTitle}
                </div>
                <div className="text-[11px] text-tx-tertiary mt-0.5 flex items-center gap-1 flex-wrap">
                  <span className="truncate max-w-[40%]">{item.fromNotebookName}</span>
                  <ChevronRight size={10} className="shrink-0 text-tx-tertiary/70" />
                  <span className="text-violet-600 dark:text-violet-400 truncate max-w-[45%]" title={item.toPath || item.toNotebookName}>
                    {item.toPath || item.toNotebookName}
                  </span>
                  <span className="ml-auto tabular-nums text-tx-tertiary">
                    {(item.confidence * 100).toFixed(0)}%
                  </span>
                </div>
              </div>
            </label>
          ))}
        </div>

        {/* 底部操作栏 */}
        <div className="px-4 py-3 border-t border-app-border flex items-center gap-2 justify-end">
          <button
            className="px-3 py-1.5 text-xs rounded-md text-tx-secondary hover:bg-app-hover"
            onClick={onCancel}
          >
            {t('common.cancel') || "取消"}
          </button>
          <button
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            onClick={onConfirm}
            disabled={checkedCount === 0}
          >
            {t('noteList.bulkAiClassifyConfirmMove', { count: checkedCount })
              || `确认移动 (${checkedCount})`}
          </button>
        </div>
      </motion.div>
    </div>,
    document.body,
  );
}
