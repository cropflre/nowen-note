export const KNOWLEDGE_TREE_CLEAR_SEARCH_EVENT = "nowen:knowledge-tree-clear-search";
export const KNOWLEDGE_TREE_REVEAL_NOTE_EVENT = "nowen:knowledge-tree-reveal-note";

export type KnowledgeTreeRevealNoteDetail = {
  noteId: string;
  revealTree?: boolean;
  notebookId?: string;
};

type PendingKnowledgeTreeReveal = {
  noteId: string;
  notebookId?: string;
  expiresAt: number;
};

const PENDING_REVEAL_TTL_MS = 5000;
let pendingTreeReveal: PendingKnowledgeTreeReveal | null = null;

/** 读取尚未被目录树消费的待定位请求（用于侧栏原本折叠、刚挂载完成时补做定位）。 */
export function peekPendingKnowledgeTreeReveal(): KnowledgeTreeRevealNoteDetail | null {
  if (!pendingTreeReveal) return null;
  if (Date.now() > pendingTreeReveal.expiresAt) {
    pendingTreeReveal = null;
    return null;
  }
  return {
    noteId: pendingTreeReveal.noteId,
    revealTree: true,
    notebookId: pendingTreeReveal.notebookId,
  };
}

/** 消费待定位请求；传入 noteId 时仅在匹配时清除，避免误清更新的定位请求。 */
export function consumePendingKnowledgeTreeReveal(noteId?: string): void {
  if (!pendingTreeReveal) return;
  if (noteId && pendingTreeReveal.noteId !== noteId) return;
  pendingTreeReveal = null;
}

export function clearPendingKnowledgeTreeReveal(): void {
  pendingTreeReveal = null;
}

/** 显式定位已打开的文档；目录内单击只定位中间列表，保留目录筛选。 */
export function revealKnowledgeTreeNote(noteId: string, revealTree = true, notebookId?: string): void {
  if (revealTree) {
    pendingTreeReveal = {
      noteId,
      notebookId,
      expiresAt: Date.now() + PENDING_REVEAL_TTL_MS,
    };
  } else {
    clearPendingKnowledgeTreeReveal();
  }
  window.dispatchEvent(new CustomEvent<KnowledgeTreeRevealNoteDetail>(
    KNOWLEDGE_TREE_REVEAL_NOTE_EVENT,
    { detail: { noteId, revealTree, notebookId } },
  ));
}

export type KnowledgeTreeClearSearchDetail = {
  parentId?: string | null;
  nodeId?: string;
  clearOnly?: boolean;
};

/** 文档创建成功后展开目标目录；传入新节点 ID 时，在刷新后定位并选中。 */
export function revealCreatedKnowledgeTreeNote(parentId?: string | null, nodeId?: string): void {
  window.dispatchEvent(new CustomEvent<KnowledgeTreeClearSearchDetail>(
    KNOWLEDGE_TREE_CLEAR_SEARCH_EVENT,
    { detail: { parentId, nodeId } },
  ));
}
