import Placeholder from "@tiptap/extension-placeholder";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const EMPTY_EDITOR_PLACEHOLDER_KEY = new PluginKey("emptyEditorPlaceholder");

/**
 * 仅在整篇文档为空（单个空文本块）时挂载占位装饰器。
 *
 * 默认的 @tiptap/extension-placeholder 会给每次回车产生的新空段落都加上
 * `class="is-empty"` 和 `data-placeholder`，并在中文输入法输入首个字符的
 * composition 事务中途同步移除这些属性；在 Windows 自带微软拼音等 TSF 输入法下，
 * 组字中途修改宿主 `<p>` 属性容易打断组合态并导致首字符重复或丢失。
 */
export const EmptyEditorPlaceholder = Placeholder.extend({
  addProseMirrorPlugins() {
    const editor = this.editor;
    const { placeholder, emptyEditorClass, showOnlyWhenEditable } = this.options;

    return [
      new Plugin({
        key: EMPTY_EDITOR_PLACEHOLDER_KEY,
        props: {
          decorations: ({ doc }) => {
            if (showOnlyWhenEditable && !editor.isEditable) {
              return DecorationSet.empty;
            }
            if (!editor.isEmpty || doc.childCount !== 1) {
              return DecorationSet.empty;
            }
            const first = doc.firstChild;
            if (!first || !first.type.isTextblock || first.content.size > 0) {
              return DecorationSet.empty;
            }
            const text = typeof placeholder === "function"
              ? placeholder({ editor, node: first, pos: 0, hasAnchor: true })
              : placeholder;
            return DecorationSet.create(doc, [
              Decoration.node(0, first.nodeSize, {
                class: emptyEditorClass,
                "data-placeholder": text,
              }),
            ]);
          },
        },
      }),
    ];
  },
});
