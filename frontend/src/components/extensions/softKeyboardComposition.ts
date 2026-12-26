import { Plugin } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

/**
 * 让编辑器和安卓键盘对“正在输入的词”保持一致。
 *
 * 安卓键盘把光标所在的词一直当作正在输入，停笔也不结束；每按一个键，都把整个词重新交给浏览器。
 * ProseMirror 等 5 秒后自己结束，会出两种错：
 * - 重画刚打出的文字。键盘不知道，下一次按键把整个词又写一遍。点标题、列表改动这一段时也一样。
 * - 下一次输入时把浏览器临时选中的词当成用户的选区，接着按回车就删掉了这个词。
 *
 * 这里停笔后只取消“正在输入”的标记，不重画；键盘继续输入时接着原来的状态。
 * 页面确实换掉了那段文字时，让键盘重新开始。
 */

const IDLE_MS = 5_000;

/** ProseMirror 没有公开这两项。 */
interface CompositionState {
  composing: boolean;
  composingTimeout: ReturnType<typeof setTimeout> | number;
}

const stateOf = (view: EditorView) => (view as unknown as { input: CompositionState }).input;

/** 这个属性变一下，安卓就让键盘重新开始；两种取值的回车键一样。Chrome 77 之前不起作用。 */
function restartKeyboard({ dom }: EditorView) {
  if (dom.hasAttribute("enterkeyhint")) dom.removeAttribute("enterkeyhint");
  else dom.setAttribute("enterkeyhint", "enter");
}

export function createCompositionPlugin() {
  /** 键盘是否还在输入一个词，与编辑器自己的标记无关。 */
  let open = false;
  /** 正在输入的文字所在的节点。节点被移走或内容被整体改写时，范围收拢成空，浏览器也是这样判断的。 */
  let typed: Range | null = null;
  let browserIsWriting = false;

  const watchTypedText = (view: EditorView) => {
    const { ownerDocument } = view.dom;
    const node = ownerDocument.getSelection()?.focusNode;
    typed = null;
    if (node?.nodeType !== Node.TEXT_NODE || !view.dom.contains(node)) return;
    typed = ownerDocument.createRange();
    typed.selectNodeContents(node);
  };

  const close = () => {
    open = false;
    typed = null;
  };

  /** 停笔时已经取消了标记，键盘却还在输入同一个词：接着原来的状态。要赶在 ProseMirror 处理之前。 */
  const resume = (view: EditorView) => {
    if (open) stateOf(view).composing = true;
  };

  /** ProseMirror 处理完这个事件后，把它定的“结束并重画”换成只取消标记。 */
  const keepTypedText = (view: EditorView) => {
    void Promise.resolve().then(() => {
      const state = stateOf(view);
      if (!open || !state.composing) return;
      clearTimeout(state.composingTimeout);
      state.composingTimeout = setTimeout(() => { state.composing = false; }, IDLE_MS);
    });
  };

  return new Plugin({
    view: () => ({
      update: (view) => {
        if (browserIsWriting || !open || !typed?.collapsed) return;
        close();
        stateOf(view).composing = false;
        restartKeyboard(view);
      },
      destroy: close,
    }),
    props: {
      handleDOMEvents: {
        compositionstart: (view) => {
          open = true;
          watchTypedText(view);
          keepTypedText(view);
          return false;
        },
        compositionupdate: (view) => {
          resume(view);
          open = true;
          keepTypedText(view);
          return false;
        },
        compositionend: (view) => {
          resume(view);
          close();
          return false;
        },
        beforeinput: (_view, event) => {
          browserIsWriting = event.inputType === "insertCompositionText";
          return false;
        },
        input: (view) => {
          browserIsWriting = false;
          if (open) watchTypedText(view);
          return false;
        },
      },
    },
  });
}
