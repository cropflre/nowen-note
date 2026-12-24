import type React from "react";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorProps } from "@tiptap/pm/view";
import { captureAsyncInsertAnchor, type AsyncInsertAnchor } from "@/lib/asyncEditorInsert";
import { isPreserveSelectionMediaDrop } from "@/lib/mediaExperience";
import { insertFiles, type FileInsertionContext } from "./fileInsertion";

interface DropOptions extends FileInsertionContext {
  mediaPickerAnchorRef: React.MutableRefObject<AsyncInsertAnchor | null>;
}

/**
 * 拖拽文件到编辑器：任意类型都走 /api/attachments 上传。
 *   - 图片 → setImage；
 *   - 非图片 → 插入附件链接。
 * 只在有 dataTransfer.files 时接管；其它情况（从编辑器内拖动节点）让 Tiptap/PM 默认处理。
 *
 * 注意：ProseMirror 会在拖拽过程中把当前光标放到鼠标释放位置，所以这里直接
 * replaceSelection 就会落在期望位置。
 */
export function createDropHandler({ mediaPickerAnchorRef, ...context }: DropOptions): NonNullable<EditorProps["handleDrop"]> {
  const { noteRef, asyncInsertAnchorsRef } = context;
  return (view, event, _slice, moved) => {
    if (moved) return false; // 编辑器内部移动节点，不拦截
    const dt = (event as DragEvent).dataTransfer;
    const files = dt ? Array.from(dt.files || []) : [];
    if (files.length === 0) return false;
    event.preventDefault();

    if (!noteRef.current?.id) return true;

    const preserveSelection = isPreserveSelectionMediaDrop(event);
    if (!preserveSelection) {
      // 真实拖放文件：把落点换算到 PM 坐标，用 TextSelection.near 兼容块边界位置。
      try {
        const coords = view.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY });
        if (coords) {
          const clamped = Math.max(0, Math.min(view.state.doc.content.size, coords.pos));
          const selection = TextSelection.near(view.state.doc.resolve(clamped));
          const tr = view.state.tr.setSelection(selection);
          view.dispatch(tr);
        }
      } catch {
        /* ignore */
      }
    }

    let dropInsertAnchor: AsyncInsertAnchor;
    if (preserveSelection && mediaPickerAnchorRef.current?.active) {
      dropInsertAnchor = mediaPickerAnchorRef.current;
      mediaPickerAnchorRef.current = null;
    } else {
      dropInsertAnchor = captureAsyncInsertAnchor(view);
      asyncInsertAnchorsRef.current.add(dropInsertAnchor);
    }

    insertFiles(view, files, {
      anchor: dropInsertAnchor,
      source: "drag-drop",
      keepFailures: !preserveSelection,
      context,
    });
    return true;
  };
}
