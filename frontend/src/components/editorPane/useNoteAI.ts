import { aiClipboardText, createAiProvenance, markAiMarkdown } from "@/lib/aiContentProvenance";
import React, { useCallback, useState, useEffect } from "react";
import type { NoteEditorHandle } from "@/components/editors/types";
import type { useApp, useAppActions } from "@/store/AppContext";
import { api } from "@/lib/api";
import { parseMermaidMindmap, normalizeMindMapData } from "@/lib/mindmapTransform";
import { MindMapData, type Note } from "@/types";
import { toast } from "@/lib/toast";
import { extractFinalAnswer, parseAiTags } from "@/lib/aiOutput";
import { buildAiContext } from "@/lib/aiContextBuilder";
import { is409Error } from "@/lib/optimisticLockApi";
import { pushMindMapAppPath } from "@/lib/mindMapDeepLink";
import type { TFunction } from "i18next";

interface NoteAIOptions {
  aiAvailable: boolean;
  activeNote: Note | null;
  editorHandleRef: React.MutableRefObject<NoteEditorHandle | null>;
  t: TFunction;
  actions: ReturnType<typeof useAppActions>;
  state: ReturnType<typeof useApp>["state"];
  /** 编辑器绑定的协同文档；为空时正文走 REST 保存。 */
  collabYDocRef: React.MutableRefObject<object | null>;
}

export function useNoteAI({ aiAvailable, activeNote, editorHandleRef, t, actions, state, collabYDocRef }: NoteAIOptions) {
  const [aiTitleLoading, setAiTitleLoading] = useState(false);
  const handleAITitle = useCallback(async () => {
    if (!aiAvailable || !activeNote || !activeNote.contentText || aiTitleLoading) return;
    setAiTitleLoading(true);
    try {
      try { editorHandleRef.current?.flushSave(); } catch { /* ignore */ }

      const titleCtx = buildAiContext({ action: "title", title: activeNote.title, contentText: activeNote.contentText, maxInputTokens: 1500 });
      if (titleCtx.notice) toast.info(titleCtx.notice);
      const rawTitle = await api.aiChat("title", titleCtx.promptText);
      const cleaned = extractFinalAnswer(rawTitle).replace(/^["‘’“”'']+|["‘’“”'']+$/g, "").trim()
      if (!cleaned) {
      toast.error(t("editor.aiTitleFailed") || "AI 未返回有效标题");
        return;
      }

      const doUpdate = async (version: number) =>
        api.updateNote(activeNote.id, {
          title: `${t("ai.generatedTitlePrefix")}${cleaned}`,
          contentFormat: activeNote.contentFormat,
          version,
          // 协同写回正文会推进版本号，见 useEditorSave。
          ...(collabYDocRef.current ? { baseTitle: activeNote.title } : {}),
        });

      let updated;
      try {
        updated = await doUpdate(activeNote.version);
      } catch (err: any) {
        if (is409Error(err)) {
          actions.setSyncStatus("error");
          toast.error(t("editor.versionConflict") || "内容已被其他设备更新，请刷新或打开版本历史处理");
          return;
        }
        throw err;
      }

      actions.setActiveNote(updated);
      actions.updateNoteInList({ id: updated.id, title: updated.title, updatedAt: updated.updatedAt });
      actions.updateNoteTab({
        id: updated.id,
        title: updated.title,
        updatedAt: updated.updatedAt,
        contentFormat: updated.contentFormat,
        isLocked: updated.isLocked,
        isTrashed: updated.isTrashed,
      });
      toast.success(t("editor.aiTitleApplied") || "已应用 AI 生成的标题");
    } catch (e: any) {
      console.error("AI title error:", e);
      toast.error(e?.message || t("editor.aiTitleFailed") || "AI 生成标题失败");
    } finally {
      setAiTitleLoading(false);
    }
  }, [activeNote, actions, aiAvailable, aiTitleLoading, t, editorHandleRef, collabYDocRef]);

  // 根据正文推荐标签。
  const [aiTagsLoading, setAiTagsLoading] = useState(false);
  const handleAITags = useCallback(async () => {
    if (!aiAvailable || !activeNote || !activeNote.contentText || aiTagsLoading) return;
    setAiTagsLoading(true);
    try {
      const tagsCtx = buildAiContext({ action: "tags", title: activeNote.title, contentText: activeNote.contentText, maxInputTokens: 1800 });
      if (tagsCtx.notice) toast.info(tagsCtx.notice);
      const raw = await api.aiChat("tags", tagsCtx.promptText);
      const tagNames = parseAiTags(raw, 5);
      if (tagNames.length === 0) {
        toast.error(t("editor.aiTagsFailed") || "AI 未返回有效标签");
        setAiTagsLoading(false);
        return;
      }
      for (const name of tagNames) {
        const existing = state.tags.find(t => t.name === name);
        let tagId: string;
        if (existing) {
          tagId = existing.id;
        } else {
          const newTag = await api.createTag({ name });
          tagId = newTag.id;
        }
        const noteTags = activeNote.tags || [];
        if (!noteTags.find(t => t.id === tagId)) {
          await api.addTagToNote(activeNote.id, tagId);
        }
      }
      const updatedNote = await api.getNote(activeNote.id);
      actions.setActiveNote(updatedNote);
      api.getTags().then(actions.setTags).catch(console.error);
    } catch (e: any) { console.error("AI tags error:", e); toast.error(e?.message || t("editor.aiTagsFailed") || "AI 推荐标签失败"); }
    setAiTagsLoading(false);
  }, [activeNote, actions, state.tags, aiAvailable, aiTagsLoading]);

  const [aiSummaryLoading, setAiSummaryLoading] = useState(false);
  const [aiSummaryResult, setAiSummaryResult] = useState("");
  const [showSummaryDialog, setShowSummaryDialog] = useState(false);

  const handleAISummary = useCallback(async () => {
    if (!aiAvailable || !activeNote || aiSummaryLoading) return;
    const snap = editorHandleRef.current?.getSnapshot?.();
    const text = (snap?.contentText || activeNote.contentText || "").trim();
    if (!text) {
      toast.error(t("editor.aiSummaryEmptyContent") || "当前笔记内容为空，无法总结");
      return;
    }
    setAiSummaryLoading(true);
    setAiSummaryResult("");
    setShowSummaryDialog(true);
    try {
      const summaryCtx = buildAiContext({ action: "summarize", title: activeNote.title, contentText: text, maxInputTokens: 1800 });
      if (summaryCtx.notice) toast.info(summaryCtx.notice);
      let result: string;
      if (summaryCtx.strategy === "chunked" && summaryCtx.chunks && summaryCtx.chunks.length > 1) {
        const partials: string[] = [];
        for (const chunk of summaryCtx.chunks) {
          const partial = await api.aiChat("summarize", chunk.text);
          partials.push(partial.trim());
        }
        result = await api.aiChat("summarize", partials.join("\n\n---\n\n"));
      } else {
        result = await api.aiChat("summarize", summaryCtx.promptText);
      }
      result = extractFinalAnswer(result)
      if (!result.trim()) {
      toast.error(t("editor.aiSummaryEmptyResult") || "AI 未返回有效总结");
        setShowSummaryDialog(false);
        return;
      }
      setAiSummaryResult(result.trim());
    } catch (e: any) {
      console.error("AI summary error:", e);
      toast.error(e?.message || t("editorOps.summaryFailed"));
      setShowSummaryDialog(false);
    } finally {
      setAiSummaryLoading(false);
    }
  }, [activeNote, aiAvailable, aiSummaryLoading, t, editorHandleRef]);

  const handleSummaryCopy = useCallback(async () => {
    if (!aiSummaryResult) return;
    try {
      await navigator.clipboard.writeText(aiClipboardText(aiSummaryResult, true, t("ai.generatedLabel")));
      toast.success(t("editor.aiSummaryCopied") || "已复制");
    } catch {
      toast.error(t("common.copyFailed"));
    }
  }, [aiSummaryResult, t]);

  const handleSummaryAppend = useCallback(async () => {
    if (!activeNote || !aiSummaryResult) return;
      const md = "\n\n" + markAiMarkdown("## AI 总结\n\n" + aiSummaryResult, undefined, t("ai.generatedLabel")) + "\n";
    const appended = editorHandleRef.current?.appendMarkdown?.(md);
    if (!appended) {
      try {
        await navigator.clipboard.writeText(aiClipboardText(aiSummaryResult, true, t("ai.generatedLabel")));
      toast.success(t("editor.aiSummaryCopied") || "已复制到剪贴板，请手动粘贴");
      } catch {
      toast.error(t("editorOps.appendFailed"));
      }
      return;
    }
    try { editorHandleRef.current?.flushSave(); } catch { /* ignore */ }
      toast.success(t("editor.aiSummaryAppended") || "已追加到笔记末尾");
    setShowSummaryDialog(false);
  }, [activeNote, aiSummaryResult, t, editorHandleRef]);

  const [aiMermaidLoading, setAiMermaidLoading] = useState(false);
  const [aiMermaidResult, setAiMermaidResult] = useState("");
  const [aiMermaidType, setAiMermaidType] = useState<"mermaid_mindmap" | "mermaid_flowchart">("mermaid_mindmap");
  const [showMermaidDialog, setShowMermaidDialog] = useState(false);
  const [showMindMapInsertDialog, setShowMindMapInsertDialog] = useState(false);

  useEffect(() => {
    const openMindMapInsert = () => setShowMindMapInsertDialog(true);
    window.addEventListener("nowen:open-mindmap-insert", openMindMapInsert);
    return () => window.removeEventListener("nowen:open-mindmap-insert", openMindMapInsert);
  }, []);

  const handleAIMermaid = useCallback(async (type: "mermaid_mindmap" | "mermaid_flowchart") => {
    if (!aiAvailable || !activeNote || aiMermaidLoading) return;
    const snap = editorHandleRef.current?.getSnapshot?.();
    const text = (snap?.contentText || activeNote.contentText || "").trim();
    if (!text) {
      toast.error(t("editor.aiSummaryEmptyContent") || "当前笔记内容为空");
      return;
    }
    setAiMermaidLoading(true);
    setAiMermaidResult("");
    setAiMermaidType(type);
    setShowMermaidDialog(true);
    try {
      const mermaidCtx = buildAiContext({ action: type, title: activeNote.title, contentText: text, maxInputTokens: 3000 });
      if (mermaidCtx.notice) toast.info(mermaidCtx.notice);
      let result = await api.aiChat(type, mermaidCtx.promptText)
      result = result.replace(/^```mermaid\s*/i, "").replace(/^```\s*/i, "").replace(/\s*```\s*$/, "").trim();
      // 从 AI 返回文本中提取 mermaid 源码（AI 可能返回思考过程 + 源码）
      const mindmapMatch = result.match(/^(mindmap[\s\S]*)/m);
      const flowchartMatch = result.match(/^(flowchart\s+TD[\s\S]*)/m);
      if (mindmapMatch) {
        result = mindmapMatch[1].trimEnd();
      } else if (flowchartMatch) {
        result = flowchartMatch[1].trimEnd();
      }
      // Sanitize: strip chars that break Mermaid mindmap parsing
      result = result.replace(/^(\s*\S+\s+)(.*?)(\s*)$/gm, (_m: string, prefix: string, body: string, tail: string) => {
        return prefix + body.replace(/[[\]{}:|]/g, " ") + tail;
      });
      if (!result) {
      toast.error(t("editor.aiSummaryEmptyResult") || "AI 未返回有效思维导图");
        setShowMermaidDialog(false);
        return;
      }
      setAiMermaidResult(result);
    } catch (e: any) {
      console.error("AI mermaid error:", e);
      toast.error(e?.message || t("editorOps.generateFailed"));
      setShowMermaidDialog(false);
    } finally {
      setAiMermaidLoading(false);
    }
  }, [activeNote, aiAvailable, aiMermaidLoading, t, editorHandleRef]);

  const handleMermaidInsert = useCallback(() => {
    if (!activeNote || !aiMermaidResult) return;
    const md = "\n\n" + markAiMarkdown("```mermaid\n" + aiMermaidResult + "\n```", undefined, t("ai.generatedLabel")) + "\n";
    const appended = editorHandleRef.current?.appendMarkdown?.(md);
    if (!appended) {
      try {
        navigator.clipboard.writeText(aiClipboardText("```mermaid\n" + aiMermaidResult + "\n```", true, t("ai.generatedLabel")));
      toast.success(t("editor.aiSummaryCopied") || "已复制到剪贴板，请手动粘贴");
    } catch { toast.error(t("common.copyFailed")); }
      return;
    }
    try { editorHandleRef.current?.flushSave(); } catch {}
      toast.success(t("editorOps.inserted"));
    setShowMermaidDialog(false);
  }, [activeNote, aiMermaidResult, t, editorHandleRef]);
  /** 将 Mermaid mindmap 源码解析为 MindMapData */
  const parseMermaidToMindMap = useCallback((source: string): MindMapData | null => {
    try {
      const data = parseMermaidMindmap(source);
      return normalizeMindMapData(data);
    } catch {
      return null;
    }
  }, []);

  const [mermaidSavingMindMap, setMermaidSavingMindMap] = useState(false);
  const handleMermaidSaveAsMindMap = useCallback(async () => {
    if (!aiMermaidResult) return;
    const data = parseMermaidToMindMap(aiMermaidResult);
    if (!data) {
      toast.error(t("editorOps.mindmapConversionFailed"));
      return;
    }
    setMermaidSavingMindMap(true);
    try {
      const title = data.root.text.slice(0, 50) || t("editorOps.mindmapDefaultTitle");
      data.aiProvenance = createAiProvenance();
      const created = await api.createMindMap({ title, data: JSON.stringify(data) });
      toast.success(t("editorOps.mindmapSaved"));
      setShowMermaidDialog(false);
      pushMindMapAppPath(created.id);
    } catch (e: any) {
      console.error("Save mindmap error:", e);
      toast.error(e?.message || t("editorOps.saveFailed"));
    } finally {
      setMermaidSavingMindMap(false);
    }
  }, [aiMermaidResult, parseMermaidToMindMap]);

  return {
    setShowSummaryDialog,
    setShowMermaidDialog,
    handleAITitle,
    aiTitleLoading,
    handleAITags,
    aiTagsLoading,
    handleAISummary,
    aiSummaryLoading,
    handleAIMermaid,
    aiMermaidLoading,
    showSummaryDialog,
    aiSummaryResult,
    handleSummaryCopy,
    handleSummaryAppend,
    showMindMapInsertDialog,
    setShowMindMapInsertDialog,
    showMermaidDialog,
    aiMermaidType,
    aiMermaidResult,
    handleMermaidInsert,
    handleMermaidSaveAsMindMap,
    mermaidSavingMindMap,
  };
}
