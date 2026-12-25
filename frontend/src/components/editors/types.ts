/**
 * 笔记编辑器统一契约（Tiptap / Markdown 两个引擎共用）
 * ----------------------------------------------------
 * 任何新编辑器引擎都应实现 `NoteEditorProps` 和可选的 `NoteEditorHandle`，
 * 保证 `EditorPane` 可以通过 `resolveEditorMode()` 无差别切换。
 *
 * 为何要集中定义：
 *   - 历史上两个编辑器的 props 形状靠"人工约定"保持一致，
 *     一旦一边改动忘了同步，就会出现类型正常但运行行为分裂的问题。
 *   - 通过显式共享类型，TS 编译期即可发现不对齐。
 */

import type { Note, Tag } from "@/types";
import type * as Y from "yjs";
import type { CjkTypographyAction } from "@/lib/cjkTypography";
import type { EditorLine, EditorLineEdit, EditorLineRange } from "@/lib/editorLineModel";
import type { Awareness } from "y-protocols/awareness";

/** 标题项（大纲/跳转用） */
export interface NoteEditorHeading {
  id: string;
  level: number;
  text: string;
  /**
   * Tiptap：ProseMirror 位置
   * Markdown：文档字符偏移
   * 调用方只需把它透传回编辑器的 `scrollTo`。
   */
  pos: number;
}

/** 编辑器更新回调载荷 */
export interface NoteEditorUpdatePayload {
  /** Phase 3 起：CRDT 模式下 content 由服务端 Y.Doc 持久化，前端不再传此字段 */
  content?: string;
  contentText?: string;
  title: string;
  /** P0: debounce 调度时快照的 noteId，防止切换笔记后写错目标 */
  _noteId?: string;
  /** Tiptap 本地保存代次；仅用于把 REST ACK 精确关联到发起它的编辑器快照。 */
  _saveGeneration?: number;
}

/** 两个编辑器引擎统一的 props 契约 */
export interface NoteEditorProps {
  note: Note;
  onUpdate: (data: NoteEditorUpdatePayload) => void;
  /** Emits the latest in-memory document for read-only split mirrors without persisting it. */
  onLocalUpdate?: (data: NoteEditorUpdatePayload) => void;
  onTagsChange?: (tags: Tag[]) => void;
  onHeadingsChange?: (headings: NoteEditorHeading[]) => void;
  onEditorReady?: (scrollTo: (pos: number) => void) => void;
  /** 打开笔记回调（用于笔记引用跳转） */
  onOpenNote?: (noteId: string) => void;
  editable?: boolean;
  /**
   * false：这个实例的笔记不是应用的 activeNote（分屏副栏），保存只能走 onUpdate。
   * 块级保存和分窗编辑会把结果写进 activeNote，在这种实例里必须关闭。
   */
  ownsActiveNote?: boolean;
  /** 访客模式（分享页）：禁用依赖登录态的能力（TagInput、AI 助手等） */
  isGuest?: boolean;
  /** SEARCH-NOTE-BODY-HIGHLIGHT-01: 外部搜索关键词，编辑器内高亮并定位 */
  searchQuery?: string;
  /**
   * Phase 3（可选）：CRDT 协同
   * 提供 yDoc 后，编辑器把已经写下的字并进 yDoc.getText("content")，原地与它同步（见 sharedMarkdownEditor）：
   *   - content 部分不再靠 note.content 驱动
   *   - 不再对 content 做本地 debounce 保存（仅 meta 字段通过 onUpdate 通知）
   * 接上之前照常走 onUpdate；是否接上看 `NoteEditorHandle.isShared`。
   * MarkdownEditor 已实现；TiptapEditor 未实现时应忽略这两项（回退到 Phase 2 行为）。
   */
  yDoc?: Y.Doc | null;
  awareness?: Awareness | null;
}

/**
 * 通过 `useImperativeHandle` 暴露给父组件的命令式 API。
 *
 * - flushSave：切换编辑器 / 切换笔记 / 窗口关闭前把 debounce 中的 pending
 *   更新立即落盘。
 * - getSnapshot：**同步**读取编辑器实例当前最新内容，用于"切换编辑器"
 *   这种临界动作——flushSave 只是触发异步 PUT，activeNote.content 要等
 *   网络回包后才更新；而切换 MD↔RTE 是同步行为，新编辑器 mount 时拿到的
 *   还是旧 note.content。getSnapshot 让调用方可以在切换瞬间直接把新内容
 *   回填到 activeNote，新编辑器 mount 就能看到正确数据，不会闪一下旧内容、
 *   也不会因为 mount 时的 effect 误把旧内容当作"权威来源"反向覆盖用户输入。
 */
export interface NoteEditorHandle {
  getAgentSelection?: () => string;
  applyAgentEdits?: (original: string, edits: import("@/lib/agentEdits").AgentEdit[], provenance?: import("@/lib/aiContentProvenance").AiProvenance) => boolean;
  /** 立即触发一次 onUpdate（跳过 debounce）。无 pending 更新时为 no-op。 */
  flushSave: () => void;
  /** Manually apply a protected CJK typography action as one undoable edit. */
  applyCjkTypography?: (action: CjkTypographyAction) => boolean;
  /**
   * 丢弃 pending 的 debounce 更新（清 timer，不派发 onUpdate）。
   * 用于"切换编辑器"这类场景：调用方已经自己以规范化后的内容发起 PUT，
   * 不希望编辑器内部的 debounce 再额外派发一次可能带旧格式（如 Tiptap JSON）
   * 的 PUT 覆盖前一次。
   * 未实现或无 pending 时为 no-op。
   */
  discardPending?: () => void;
  /**
   * 同步取编辑器当前最新内容。
   * 未就绪（编辑器尚未 mount）时返回 null。
   * CRDT 模式下 content 由 yDoc 接管，返回的 content 仅供临时回填，不代表服务端权威。
   */
  getSnapshot?: () => { content: string; contentText: string; title?: string } | null;
  /**
   * 标记一次已经由当前编辑器发起并得到服务器确认的保存，须在把正文写回 note 之前调用。
   * saveGeneration 取发出时的 `_saveGeneration`；父组件自己取快照写入的（手动同步）传 0。
   */
  acknowledgeSave?: (ack: {
    noteId: string;
    version: number;
    content: string;
    saveGeneration: number;
    preserveLocalEditor: boolean;
  }) => void;
  /**
   * 编辑器是否已 mount 并可被命令式 API 安全调用。
   *
   * 背景：切换 MD↔RTE 的瞬间，旧编辑器组件会被卸载、新编辑器尚未 mount，
   * 调用方若在这段窗口误触 flushSave / getSnapshot，会读到 null 且无法区分
   * "编辑器真没内容"还是"编辑器还没装好"。isReady() 让调用方显式判断。
   *
   * 可选：不实现的旧适配返回 undefined，调用方应视为"假定就绪"。
   */
  isReady?: () => boolean;
  /**
   * 在当前光标/选区位置插入 Markdown。
   * 用于“插入脑图/附件”等傻瓜式入口：用户只选择对象，不需要看到或输入底层引用语法。
   * 未实现时调用方可退回 appendMarkdown。
   */
  insertMarkdownAtCursor?: (markdown: string) => boolean;
  /** 用 Markdown/富文本结构块替换当前选区（无选区时在光标处插入），单次可撤销。 */
  replaceSelectionWithMarkdown?: (markdown: string) => boolean;
  /** 保留当前选区原文，在其下方插入 Markdown 内容，方便对比与二次编辑。 */
  insertMarkdownAfterSelection?: (markdown: string) => boolean;
  /** 向文档开头插入 Markdown 内容（适合插入摘要、目录等）。 */
  prependMarkdown?: (markdown: string) => boolean;
  /**
   * 向编辑器末尾追加 Markdown 文本。
   * 编辑器内部负责将 Markdown 转为自身格式并插入，调用方不直接操作 content JSON。
   * 未实现时返回 false，调用方应 fallback 到复制。
   */
  appendMarkdown?: (markdown: string) => boolean;
  /** 撤回最近一次编辑（用于 AI 写入后的一键撤回）。 */
  undoLastEdit?: () => boolean;
  /** 获取当前光标所在的章节标题与正文（用于长文档局部 AI 上下文）。 */
  getCurrentSection?: () => { heading: string; text: string } | null;
  /** 滚动定位并选中文档中匹配的原文片段（用于点击 AI 修改卡片跳转原文）。 */
  scrollToText?: (snippet: string) => boolean;
  /** 按行读取当前正文（含未保存的输入）；行的定义见 editorLineModel。未就绪时返回 null。 */
  getDocumentLines?: () => EditorLine[] | null;
  /** 按行号滚动定位，并选中命中片段或整段行。 */
  revealLineRange?: (range: EditorLineRange) => boolean;
  /** 逐处核对原文后以单次可撤销事务写入；任何一处对不上都不写入并返回 false。 */
  applyLineEdits?: (edits: readonly EditorLineEdit[]) => boolean;
  /** 正文正由协同的共享文档同步，不走 onUpdate；同一处修改不能再从别的路保存。 */
  isShared?: () => boolean;
}
