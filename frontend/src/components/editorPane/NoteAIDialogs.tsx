import AiGeneratedNotice from "@/components/aiCollaboration/AiGeneratedNotice";
import { aiClipboardText } from "@/lib/aiContentProvenance";
import React from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Loader2, X, Sparkles, Network } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { NoteEditorHandle } from "@/components/editors/types";
import type { Note } from "@/types";
import { toast } from "@/lib/toast";
import MermaidView from "@/components/MermaidView";
import MindMapEmbedInsertDialog from "@/components/MindMapEmbedInsertDialog";
import type { TFunction } from "i18next";
import type { useNoteAI } from "./useNoteAI";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

interface NoteAIDialogsProps {
  noteAI: ReturnType<typeof useNoteAI>;
  aiAvailable: boolean;
  t: TFunction;
  activeNote: Note;
  effectiveLocked: boolean;
  isTrashed: boolean;
  noteIsFullHtmlDoc: boolean;
  canEditActiveNote: boolean;
  activeNoteRef: React.MutableRefObject<Note | null>;
  editorHandleRef: React.MutableRefObject<NoteEditorHandle | null>;
}

export function NoteAIDialogs({
  noteAI,
  aiAvailable,
  t,
  activeNote,
  effectiveLocked,
  isTrashed,
  noteIsFullHtmlDoc,
  canEditActiveNote,
  activeNoteRef,
  editorHandleRef,
}: NoteAIDialogsProps) {
  const {
    showSummaryDialog,
    aiSummaryLoading,
    setShowSummaryDialog,
    aiSummaryResult,
    handleSummaryCopy,
    handleSummaryAppend,
    handleAISummary,
    showMindMapInsertDialog,
    setShowMindMapInsertDialog,
    showMermaidDialog,
    aiMermaidLoading,
    setShowMermaidDialog,
    aiMermaidType,
    aiMermaidResult,
    handleMermaidInsert,
    handleMermaidSaveAsMindMap,
    mermaidSavingMindMap,
    handleAIMermaid,
  } = noteAI;

  return (
    <>
      <AnimatePresence>
        {aiAvailable && showSummaryDialog && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
            onClick={() => { if (!aiSummaryLoading) setShowSummaryDialog(false); }}
          >
            <MobileBackClose onBack={() => { if (!aiSummaryLoading) setShowSummaryDialog(false); }} />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-app-surface border border-app-border rounded-xl shadow-2xl w-full max-w-lg max-h-[80vh] flex flex-col"
            >
              <div className="flex items-center justify-between px-5 py-3.5 border-b border-app-border">
                <div className="flex items-center gap-2">
                  <Sparkles size={16} className="text-violet-500" />
<h3 className="text-sm font-semibold text-tx-primary">{t("editor.aiSummaryTitle") || "单篇笔记总结"}</h3>
                </div>
                <button
                  onClick={() => { if (!aiSummaryLoading) setShowSummaryDialog(false); }}
                  className="p-1 rounded hover:bg-app-hover text-tx-secondary transition-colors"
                >
                  <X size={16} />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto px-5 py-4">
                {aiSummaryLoading ? (
                  <div className="flex flex-col items-center justify-center py-10 gap-3">
                    <Loader2 size={24} className="animate-spin text-violet-500" />
                    <span className="text-sm text-tx-secondary">{t("editor.aiSummaryGenerating") || "正在生成总结..."}</span>
                  </div>
                ) : (
                  <div className="text-sm text-tx-primary whitespace-pre-wrap leading-relaxed">
                    <AiGeneratedNotice />
                    {aiSummaryResult}
                  </div>
                )}
              </div>
              {!aiSummaryLoading && aiSummaryResult && (
                <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-app-border">
                  <div className="flex items-center gap-2">
                    <Button variant="outline" size="sm" onClick={handleSummaryCopy}>
                      {t("editor.aiSummaryCopy") || "复制"}
                    </Button>
                    <Button variant="outline" size="sm" onClick={handleSummaryAppend}>
                      {t("editor.aiSummaryAppend") || "追加到文末"}
                    </Button>
                    <Button variant="outline" size="sm" onClick={handleAISummary}>
                      {t("editor.aiSummaryRegenerate") || "重新生成"}
                    </Button>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => setShowSummaryDialog(false)}>
                    {t("editor.aiSummaryClose") || "关闭"}
                  </Button>
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <MindMapEmbedInsertDialog
        open={showMindMapInsertDialog && !!activeNote && !effectiveLocked && !isTrashed && !noteIsFullHtmlDoc && canEditActiveNote}
        workspaceId={activeNote?.workspaceId ?? null}
        onClose={() => setShowMindMapInsertDialog(false)}
        onInsert={(id) => {
          if (!activeNote || activeNoteRef.current?.id !== activeNote.id || effectiveLocked || isTrashed || noteIsFullHtmlDoc || !canEditActiveNote) return false;
          const markdown = `\n\n![[mindmap:${id}]]\n\n`;
          const editorHandle = editorHandleRef.current;
          const insertedAtCursor = editorHandle?.insertMarkdownAtCursor?.(markdown) === true;
          const inserted = insertedAtCursor || editorHandle?.appendMarkdown?.(markdown) === true;
          if (inserted) {
            editorHandle?.flushSave?.();
            toast.success(t("editor.mindMapInserted"));
          }
          return inserted;
        }}
      />
      <AnimatePresence>
        {aiAvailable && showMermaidDialog && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
            onClick={() => { if (!aiMermaidLoading) setShowMermaidDialog(false); }}
          >
            <MobileBackClose onBack={() => { if (!aiMermaidLoading) setShowMermaidDialog(false); }} />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-app-surface border border-app-border rounded-xl shadow-2xl w-full max-w-2xl max-h-[85vh] flex flex-col"
            >
              <div className="flex items-center justify-between px-5 py-3.5 border-b border-app-border">
                <div className="flex items-center gap-2">
                  <Network size={16} className="text-violet-500" />
                  <h3 className="text-sm font-semibold text-tx-primary">{aiMermaidType === "mermaid_mindmap" ? t("editor.aiMindMap") : t("editor.aiFlowchart")}</h3>
                </div>
                <button onClick={() => { if (!aiMermaidLoading) setShowMermaidDialog(false); }} className="p-1 rounded hover:bg-app-hover text-tx-secondary transition-colors">
                  <X size={16} />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto px-5 py-4">
                {aiMermaidLoading ? (
                  <div className="flex flex-col items-center justify-center py-10 gap-3">
                    <Loader2 size={24} className="animate-spin text-violet-500" />
                    <span className="text-sm text-tx-secondary">{t("editor.generating")}</span>
                  </div>
                ) : aiMermaidResult ? (
                  <div className="rounded-lg border border-app-border overflow-hidden">
                    <AiGeneratedNotice />
                    <MermaidView source={aiMermaidResult} debounceMs={0} />
                  </div>
                ) : null}
              </div>
              {!aiMermaidLoading && aiMermaidResult && (
                <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-app-border">
                  <div className="flex items-center gap-2">
                    <Button variant="outline" size="sm" onClick={() => { navigator.clipboard.writeText(aiClipboardText(aiMermaidResult, true, t("ai.generatedLabel"))); toast.success(t("common.copied")); }}>
                      {t("slash.mermaidCopySource")}
                    </Button>
                    <Button variant="outline" size="sm" onClick={handleMermaidInsert}>
                      {t("editor.insertIntoNote")}
                    </Button>
                    {aiMermaidType === "mermaid_mindmap" && (
                      <Button variant="outline" size="sm" onClick={handleMermaidSaveAsMindMap} disabled={mermaidSavingMindMap}>
                        {mermaidSavingMindMap ? t("common.saving") : t("editor.saveAsMindMap")}
                      </Button>
                    )}
                    <Button variant="outline" size="sm" onClick={() => handleAIMermaid(aiMermaidType)}>
                      {t("editor.aiSummaryRegenerate")}
                    </Button>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => setShowMermaidDialog(false)}>{t("common.close")}</Button>
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
