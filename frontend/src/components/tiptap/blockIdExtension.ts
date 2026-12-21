import { Editor, Extension } from "@tiptap/react";
import { Plugin, PluginKey } from "prosemirror-state";

/**
 * BLOCK-ID-01: 块 ID 扩展
 *
 * 给 heading 节点增加稳定 blockId，用于后续标题块引用。
 *
 * 特性：
 *   - 新建 heading 自动生成 blockId（blk_ 前缀 + UUID）
 *   - 旧笔记加载后自动补齐缺失的 blockId
 *   - 编辑 heading 文本时 blockId 不变化
 *   - DOM 渲染 data-block-id 属性，支持 querySelector 定位
 *   - TipTap JSON 中保存 attrs.blockId
 *
 * 限制：
 *   - 处理 heading / paragraph / listItem / taskItem / blockquote / codeBlock / table
 *   - 顶层 video / blockEmbed / mathBlock 使用独立块身份；inline image 归属父段落
 */
const BLOCK_ID_FLUSH_META = "blockIdFlush";

function isEditorComposing(editor: Editor | null | undefined): boolean {
  if (!editor || editor.isDestroyed) return false;
  try {
    return Boolean(editor.view?.composing);
  } catch {
    return false;
  }
}

export const BlockIdExtension = Extension.create({
  name: "blockId",

  addGlobalAttributes() {
    return [
      {
        types: ["heading", "paragraph", "listItem", "taskItem", "blockquote", "codeBlock", "table", "video", "blockEmbed", "mathBlock"],
        attributes: {
          blockId: {
            default: null,
            keepOnSplit: false,
            parseHTML: (element) => element.getAttribute("data-block-id") || null,
            renderHTML: (attributes) => {
              if (!attributes.blockId) return {};
              return { "data-block-id": attributes.blockId };
            },
          },
        },
      },
    ];
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    let pendingAfterComposition = false;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const clearFlushTimer = () => {
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    };

    return [
      new Plugin({
        key: new PluginKey("blockId"),
        props: {
          handleDOMEvents: {
            compositionend: (view) => {
              clearFlushTimer();
              flushTimer = setTimeout(() => {
                flushTimer = null;
                if (view.isDestroyed || view.composing || !pendingAfterComposition) return;
                pendingAfterComposition = false;
                view.dispatch(
                  view.state.tr
                    .setMeta("addToHistory", false)
                    .setMeta(BLOCK_ID_FLUSH_META, true),
                );
              }, 0);
              return false;
            },
          },
        },
        view() {
          return {
            destroy() {
              clearFlushTimer();
            },
          };
        },
        appendTransaction: (transactions, _oldState, newState) => {
          const flushRequested = transactions.some((tr) => tr.getMeta(BLOCK_ID_FLUSH_META) === true);
          // 只在有文档变更或 compositionend 补齐请求时处理
          const docChanged = transactions.some((tr) => tr.docChanged);
          if (!docChanged && !flushRequested) return null;

          // 绝不在 IME composition 中途调用 setNodeMarkup：
          // blockId 变化会让 NodeViewDesc.sameMarkup() 返回 false，导致 ProseMirror
          // 在组字中途销毁并重建正在输入的 <p> DOM 节点，打断中文输入法导致首字符重复或丢失。
          const isComposing = isEditorComposing(editor)
            || transactions.some((tr) => tr.getMeta("composition") != null);
          if (isComposing) {
            pendingAfterComposition = true;
            return null;
          }
          pendingAfterComposition = false;
          clearFlushTimer();

          const tr = newState.tr;
          // BLOCK-ID-01-RV1: 不加入 undo 栈，避免用户撤销时撤销 blockId 赋值
          tr.setMeta("addToHistory", false);
          let modified = false;
          const seenIds = new Set<string>();

          // blockId 生成函数（兼容非 Secure Context 环境）
          const genBlockId = () => {
            try {
              return `blk_${crypto.randomUUID()}`;
            } catch {
              // fallback: Date.now + Math.random（Electron file:// 或旧 WebView）
              return `blk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
            }
          };

          // 扫描所有受支持块节点
          const supportedBlockTypes = new Set(["heading", "paragraph", "listItem", "taskItem", "blockquote", "codeBlock", "table", "video", "blockEmbed", "mathBlock"]);
          newState.doc.descendants((node, pos) => {
            if (!supportedBlockTypes.has(node.type.name)) return;

            const currentId = node.attrs.blockId;

            // 检查重复 blockId
            if (currentId && seenIds.has(currentId)) {
              const newId = genBlockId();
              tr.setNodeMarkup(pos, undefined, { ...node.attrs, blockId: newId });
              seenIds.add(newId); // 防御性：确保新 ID 不再重复
              modified = true;
              return;
            }

            if (currentId) {
              seenIds.add(currentId);
              return;
            }

            // 缺少 blockId，生成新的
            const newId = genBlockId();
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, blockId: newId });
            seenIds.add(newId);
            modified = true;
          });

          return modified ? tr : null;
        },
      }),
    ];
  },
});
