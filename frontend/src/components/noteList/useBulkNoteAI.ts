import { useCallback, useState } from "react";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import type { TFunction } from "i18next";
import type { ListState, ListActions } from "./types";

interface BulkNoteAIOptions {
  aiAvailable: boolean;
  selectedIds: Set<string>;
  state: ListState;
  t: TFunction;
  actions: ListActions;
}

export function useBulkNoteAI({ aiAvailable, selectedIds, state, t, actions }: BulkNoteAIOptions) {
  // P4：批量 AI 操作运行时状态
  //   kind     当前正在跑的批量动作；非 null 时禁用按钮防止并发启动
  //   progress 已完成数 / 总数，用于底部工具栏显示 "AI 处理中 3/10"
  const [bulkAiRunning, setBulkAiRunning] = useState<{
    kind: "tags" | "classify";
    done: number;
    total: number;
  } | null>(null);

  // =========================================================================
  // P4：批量 AI 操作
  // -------------------------------------------------------------------------
  // 两个动作：
  //   1) 批量 AI 标签 —— 对选中的每条笔记生成标签并关联；已有标签会被复用，不会
  //      重复创建；失败条目独立计入错误数不阻断其他。
  //   2) 批量 AI 归类 —— 调 /ai/classify 拿 top-1 建议；仅当 confidence >= 0.6
  //      且建议的 notebookId 与当前不同，才自动移动。阈值保守，避免把用户笔记
  //      错误移走；低于阈值视作"跳过"并单独计数。
  //
  // 并发控制：LLM API 容易撞 rate-limit，硬编码并发上限 3；总量超过 20 直接 toast
  //   提示用户分批操作（避免一次发 100 个请求）。
  //
  // 容错：每条独立 try/catch；最终只用一个汇总 toast，不刷屏。
  // =========================================================================

  /** 将数组切成每批 concurrency 大小，串行推进，每项独立容错 */
  const runInBatches = async <T,>(
    items: T[],
    concurrency: number,
    fn: (item: T, index: number) => Promise<void>,
    onProgress?: (done: number, total: number) => void,
  ) => {
    let done = 0;
    for (let i = 0; i < items.length; i += concurrency) {
      const batch = items.slice(i, i + concurrency);
      await Promise.all(batch.map((it, k) => fn(it, i + k).catch(() => { /* swallow */ })));
      done += batch.length;
      onProgress?.(done, items.length);
    }
  };

  const BULK_AI_HARD_LIMIT = 20;
  const BULK_AI_CONCURRENCY = 3;
  const BULK_CLASSIFY_THRESHOLD = 0.6;

  const bulkAiGenerateTags = useCallback(async () => {
    if (!aiAvailable || bulkAiRunning) return;
    const ids = Array.from(selectedIds).filter((id) => {
      const n = state.notes.find((x) => x.id === id);
      return n && !n.isLocked && n.contentText;
    });
    if (ids.length === 0) {
      toast.warning(t('noteList.bulkAiNoEligible') || "没有可处理的笔记（空白或已锁定的不参与）");
      return;
    }
    if (ids.length > BULK_AI_HARD_LIMIT) {
      toast.warning(t('noteList.bulkAiTooMany', { limit: BULK_AI_HARD_LIMIT }) || `单次最多处理 ${BULK_AI_HARD_LIMIT} 条，请分批操作`);
      return;
    }

    setBulkAiRunning({ kind: "tags", done: 0, total: ids.length });
    let okCount = 0;
    let failCount = 0;

    await runInBatches(ids, BULK_AI_CONCURRENCY, async (id) => {
      const note = state.notes.find((x) => x.id === id);
      if (!note || !note.contentText) { failCount++; return; }
      try {
        // 复用单笔记 aiChat("tags") 流程：一次 LLM 调用 + 解析 + 批量加标签
        const result = await api.aiChat("tags", note.contentText.slice(0, 2000));
        const tagNames = result.split(/[,，、\s]+/).map((s) => s.replace(/^#/, "").trim()).filter(Boolean);
        // 逐个确保 tag 存在并关联；此处串行是为避免并发对同一 tag 名重复 INSERT
        for (const name of tagNames) {
          const existing = state.tags.find((t) => t.name === name);
          let tagId: string;
          if (existing) {
            tagId = existing.id;
          } else {
            const newTag = await api.createTag({ name });
            tagId = newTag.id;
          }
          // 轻量防重：后端对已存在关联会返回 409/200，都视作成功
          try {
            await api.addTagToNote(id, tagId);
          } catch { /* ignore already-linked */ }
        }
        okCount++;
      } catch {
        failCount++;
      }
    }, (done, total) => {
      setBulkAiRunning({ kind: "tags", done, total });
    });

    setBulkAiRunning(null);
    // 刷新 tags & notes 以让左侧标签栏和笔记卡片上的 tag 胶囊立刻更新
    api.getTags().then(actions.setTags).catch(() => { /* ignore */ });
    actions.refreshNotes();
    if (failCount === 0) {
      toast.success(t('noteList.bulkAiTagsDone', { count: okCount }) || `已为 ${okCount} 条笔记生成标签`);
    } else {
      toast.warning(t('noteList.bulkAiTagsPartial', { ok: okCount, fail: failCount }) || `完成 ${okCount} 条，失败 ${failCount} 条`);
    }
  }, [aiAvailable, bulkAiRunning, selectedIds, state.notes, state.tags, actions, t]);

  // ── 批量 AI 归类：改为"扫描 → 用户确认 → 执行"两段式 ─────────────────
  // 原本是「扫描后直接移动」，用户看到结果时笔记已经被搬走，找不回来也无法反悔。
  // 现在先把 AI 建议收集到 pendingClassify，弹一个确认面板让用户审核/勾选，
  // 确认后才真正调 updateNote。单条归类入口（编辑器内）本来就是列表式交互，
  // 无需改动；此改动仅影响多选底部工具栏的 "AI 归类" 按钮。
  //
  // 数据结构：每一项代表一条"AI 建议移动"的候选，包含置信度与目标笔记本信息。
  // checked=false 可让用户逐条反选；<阈值 / 建议就是当前笔记本 的条目不会进入列表。
  type ClassifyPlanItem = {
    noteId: string;
    noteTitle: string;
    fromNotebookId: string | null;
    fromNotebookName: string;
    toNotebookId: string;
    toNotebookName: string;
    toPath?: string;           // 目标笔记本完整路径（"父/子"），有就展示
    confidence: number;        // 0~1
    checked: boolean;
  };
  const [pendingClassify, setPendingClassify] = useState<ClassifyPlanItem[] | null>(null);
  // 扫描阶段进度：done/total，用于弹窗 loading 态
  const [classifyScanning, setClassifyScanning] = useState<{ done: number; total: number } | null>(null);

  const bulkAiClassify = useCallback(async () => {
    if (!aiAvailable || bulkAiRunning || classifyScanning) return;
    const ids = Array.from(selectedIds).filter((id) => {
      const n = state.notes.find((x) => x.id === id);
      return n && !n.isLocked;
    });
    if (ids.length === 0) {
      toast.warning(t('noteList.bulkAiNoEligible') || "没有可处理的笔记（已锁定的不参与）");
      return;
    }
    if (ids.length > BULK_AI_HARD_LIMIT) {
      toast.warning(t('noteList.bulkAiTooMany', { limit: BULK_AI_HARD_LIMIT }) || `单次最多处理 ${BULK_AI_HARD_LIMIT} 条，请分批操作`);
      return;
    }
    // 跨工作区的笔记不允许批量归类——候选集是单 scope 的，
    // 混着的话后半段 notebook 会被 cross-workspace move 拒绝。
    const wsSet = new Set<string | null>(
      ids.map((id) => {
        const n = state.notes.find((x) => x.id === id);
        return (n?.workspaceId || null) as string | null;
      }),
    );
    if (wsSet.size > 1) {
      toast.warning(t('noteList.bulkAiCrossWs') || "所选笔记跨多个工作区，请分别操作");
      return;
    }

    // 阶段 1：扫描 —— 并发调 /ai/classify 收集 top-1 建议，不做任何移动
    setClassifyScanning({ done: 0, total: ids.length });
    const plan: ClassifyPlanItem[] = [];
    let skippedCount = 0; // 建议相同 / 置信度不足 / 无建议
    let failCount = 0;

    await runInBatches(ids, BULK_AI_CONCURRENCY, async (id) => {
      const note = state.notes.find((x) => x.id === id);
      if (!note) { failCount++; return; }
      try {
        const res = await api.aiClassify({ noteId: id });
        const top = res.suggestions.find((s) => s.notebookId !== note.notebookId);
        if (!top || top.confidence < BULK_CLASSIFY_THRESHOLD) {
          skippedCount++;
          return;
        }
        const fromNb = state.notebooks.find((n) => n.id === note.notebookId);
        plan.push({
          noteId: id,
          noteTitle: note.title || (t('noteList.untitled') as string) || "未命名",
          fromNotebookId: note.notebookId,
          fromNotebookName: fromNb?.name || "—",
          toNotebookId: top.notebookId,
          toNotebookName: top.notebookName,
          toPath: (top as any).path,
          confidence: top.confidence,
          checked: true, // 默认勾选，用户只需反选不想移的
        });
      } catch {
        failCount++;
      }
    }, (done, total) => {
      setClassifyScanning({ done, total });
    });

    setClassifyScanning(null);

    if (plan.length === 0) {
      // 全部没建议 / 相同 / 失败——不弹窗，直接汇总
      toast.info(
        t('noteList.bulkAiClassifyNoPlan', { skipped: skippedCount, failed: failCount })
          || `AI 未给出可移动的建议（跳过 ${skippedCount} 条，失败 ${failCount} 条）`,
      );
      return;
    }

    // 阶段 2：展示确认面板，等待用户决策；真正的移动在 confirmClassifyPlan 里
    setPendingClassify(plan);
    if (skippedCount > 0 || failCount > 0) {
      // 侧附提示：有部分条目跳过/失败，避免用户疑惑
      toast.info(
        t('noteList.bulkAiClassifyPartial', { matched: plan.length, skipped: skippedCount, failed: failCount })
          || `AI 给出 ${plan.length} 条建议，另有 ${skippedCount} 条跳过、${failCount} 条失败`,
      );
    }
  }, [aiAvailable, bulkAiRunning, classifyScanning, selectedIds, state.notes, state.notebooks, t]);

  /** 用户确认后执行真正的移动。由 pendingClassify 面板的"确认"按钮触发。 */
  const confirmClassifyPlan = useCallback(async () => {
    if (!pendingClassify || bulkAiRunning) return;
    const toMove = pendingClassify.filter((p) => p.checked);
    if (toMove.length === 0) {
      setPendingClassify(null);
      return;
    }
    setPendingClassify(null);
    setBulkAiRunning({ kind: "classify", done: 0, total: toMove.length });
    let movedCount = 0;
    let failCount = 0;

    await runInBatches(toMove, BULK_AI_CONCURRENCY, async (item) => {
      try {
        await api.updateNote(item.noteId, { notebookId: item.toNotebookId } as any);
        movedCount++;
        actions.updateNoteInList({ id: item.noteId, notebookId: item.toNotebookId });
      } catch {
        failCount++;
      }
    }, (done, total) => {
      setBulkAiRunning({ kind: "classify", done, total });
    });

    setBulkAiRunning(null);
    actions.refreshNotebooks();
    actions.refreshNotes();
    toast.success(
      t('noteList.bulkAiClassifyDone2', { moved: movedCount, failed: failCount })
        || `批量归类完成：已移动 ${movedCount} 条，失败 ${failCount} 条`,
    );
  }, [pendingClassify, bulkAiRunning, actions, t]);

  return {
    bulkAiGenerateTags,
    bulkAiRunning,
    bulkAiClassify,
    classifyScanning,
    pendingClassify,
    setPendingClassify,
    confirmClassifyPlan,
  };
}
