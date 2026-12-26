import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, TextSelection, type Selection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { createCompositionPlugin } from "./softKeyboardComposition";

/**
 * 安卓软键盘的退格和回车，按实体键处理。
 *
 * 软键盘的退格不是真正的按键：浏览器先自己改页面，ProseMirror 再从改完的页面猜发生了什么。
 * 跨段落时经常猜错：把浏览器写的内联样式存进正文、把表格套进单元格、删不掉空文本框；
 * 在代码块里按回车，光标后面的代码会丢。
 *
 * 回车能取消浏览器的动作，当场按真正的键处理。退格取消不掉（preventDefault 无效，而且做完
 * 还会挪一次光标）：不采用浏览器改出来的结果，等它做完再按键。
 * 只在一个文本块里删字、打字，仍交给浏览器。
 */

interface Key {
  key: string;
  keyCode: number;
}

const ENTER: Key = { key: "Enter", keyCode: 13 };
const KEY_OF_DELETION: Record<string, Key | undefined> = {
  deleteContentBackward: { key: "Backspace", keyCode: 8 },
  deleteContentForward: { key: "Delete", keyCode: 46 },
};

const TYPED_TEXT = new Set(["insertText", "insertCompositionText", "insertReplacementText"]);

interface PendingKey {
  key: Key;
  /** 按键作用的位置。那一处已经被整体换掉时为 null，这次按键作废。 */
  selection: Selection | null;
  /** 光标离开过能输入的地方，键盘已经被收起。 */
  keyboardClosed: boolean;
  timer: ReturnType<typeof setTimeout>;
  /** 只用来判断浏览器是否改过页面。 */
  changes: MutationObserver;
  /** ProseMirror 读浏览器改过的页面：还没读、正在读、已读完。 */
  reading: "before" | "now" | "after";
}

/** 返回是否有处理器接手。 */
function pressKey(view: EditorView, { key, keyCode }: Key) {
  const event = Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), { key, code: key, keyCode });
  return Boolean(view.someProp("handleKeyDown", (handle) => handle(view, event as unknown as KeyboardEvent)));
}

function inOneTextblock(doc: ProseMirrorNode, from: number, to: number) {
  const $from = doc.resolve(from);
  return $from.parent.isTextblock && $from.sameParent(doc.resolve(to));
}

/** 浏览器准备改动的范围。旧浏览器不提供；落在正文以外（如代码块的工具栏）时也没有。 */
function targetRange(view: EditorView, event: InputEvent) {
  const range = event.getTargetRanges?.()[0];
  if (!range) return null;
  try {
    const from = view.posAtDOM(range.startContainer, range.startOffset);
    const to = view.posAtDOM(range.endContainer, range.endOffset);
    return from < to ? { from, to } : null;
  } catch {
    return null;
  }
}

/**
 * 键盘是否要一次删掉这一段里的字（长按加速、滑动删除会这样）。
 * 收起的折叠块、隐藏的内容也可能落在范围里，用户看不见也不知道，不能跟着删；
 * 浏览器此时已选中这个范围，取出的文字只含看得见的部分，两边一致才算。
 */
function deletesShownText(view: EditorView, from: number, to: number) {
  const text = view.state.doc.textBetween(from, to);
  const shown = view.dom.ownerDocument.getSelection()?.toString().replace(/\n/g, "");
  return Boolean(text) && text === shown;
}

/** 这次删除要由编辑器处理时，返回应当作用的选区；只删一个文本块里的文字时返回 null。 */
function selectionToDelete(view: EditorView, event: InputEvent, backward: boolean): Selection | null {
  const { doc, selection } = view.state;
  const range = targetRange(view, event);
  if (!selection.empty) {
    const { from, to } = selection;
    const same = !range || (range.from === from && range.to === to);
    return same && inOneTextblock(doc, from, to) ? null : selection;
  }
  if (range) {
    if (inOneTextblock(doc, range.from, range.to)) return null;
    return deletesShownText(view, range.from, range.to)
      ? TextSelection.between(doc.resolve(range.from), doc.resolve(range.to))
      : selection;
  }
  const { $from } = selection;
  return $from.parentOffset === (backward ? 0 : $from.parent.content.size) ? selection : null;
}

/** 浏览器有时把光标留在勾选框里，或随删掉的节点一起丢掉；那里不能输入，安卓会收起键盘。 */
function caretCanType(view: EditorView) {
  const node = view.dom.ownerDocument.getSelection()?.focusNode;
  const element = node?.nodeType === Node.ELEMENT_NODE ? (node as Element) : node?.parentElement;
  const host = element?.closest("[contenteditable]");
  return Boolean(host) && view.dom.contains(host!) && host!.getAttribute("contenteditable") !== "false";
}

/** ProseMirror 可能要等 20 毫秒才读上一次改动；先读完，位置才对得上。它没有公开的接口。 */
function readEarlierChanges(view: EditorView) {
  (view as unknown as { domObserver?: { forceFlush?: () => void } }).domObserver?.forceFlush?.();
}

export function createSoftKeyboardPlugin() {
  let pending: PendingKey | null = null;
  let stopWatching = () => {};

  const drop = () => {
    if (!pending) return null;
    const current = pending;
    clearTimeout(current.timer);
    current.changes.disconnect();
    stopWatching();
    pending = null;
    return current;
  };

  const settle = (view: EditorView) => {
    const current = drop();
    if (!current || view.isDestroyed) return;
    const refocus = current.keyboardClosed || !caretCanType(view);
    if (current.selection) {
      if (!view.state.selection.eq(current.selection)) {
        view.dispatch(view.state.tr.setSelection(current.selection));
      }
      pressKey(view, current.key);
    }
    if (view.isDestroyed) return;
    // 重新获得焦点，键盘才会再出来。
    if (refocus) view.dom.blur();
    // 浏览器自己挪过光标，放回编辑器认定的位置。
    view.focus();
  };

  const wait = (view: EditorView, key: Key, selection: Selection) => {
    const changes = new MutationObserver(() => {});
    changes.observe(view.dom, { childList: true, characterData: true, subtree: true });
    pending = { key, selection, keyboardClosed: false, changes, reading: "before", timer: setTimeout(() => settle(view), 0) };
    // 在 window 上先看一眼：ProseMirror 处理这个事件时会把光标改回去。
    const { defaultView } = view.dom.ownerDocument;
    const check = () => { if (pending && !caretCanType(view)) pending.keyboardClosed = true; };
    defaultView?.addEventListener("selectionchange", check, true);
    stopWatching = () => defaultView?.removeEventListener("selectionchange", check, true);
  };

  /** 等待期间正文可能有别的改动（补块编号、收到同步的正文），按键的位置跟着走。 */
  const follow = (transactions: readonly Transaction[]) => {
    for (const tr of transactions) {
      if (!tr.docChanged || !pending?.selection) continue;
      const replaced = tr.mapping.mapResult(pending.selection.from).deletedAcross;
      pending.selection = replaced ? null : pending.selection.map(tr.doc, tr.mapping);
    }
  };

  /** ProseMirror 紧跟着浏览器的改动读一次页面。它这时发出的都不算数，页面会按原内容恢复。 */
  const discarding = () => {
    if (!pending) return false;
    if (pending.reading === "before" && pending.changes.takeRecords().length) {
      const current = pending;
      current.reading = "now";
      void Promise.resolve().then(() => { current.reading = "after"; });
    }
    return pending.reading === "now";
  };

  return new Plugin({
    filterTransaction: () => !discarding(),
    appendTransaction: (transactions) => { follow(transactions); return null; },
    view: () => ({
      // 等待期间编辑器自己的更新（如收到同步的正文）也会改页面，不能当成浏览器改的。
      update: () => { pending?.changes.takeRecords(); },
      destroy: drop,
    }),
    props: {
      handleKeyDown: discarding,
      handleDOMEvents: {
        keydown: (view) => { settle(view); return false; },
        compositionstart: (view) => { settle(view); return false; },
        beforeinput: (view, event) => {
          settle(view);
          const key = KEY_OF_DELETION[event.inputType];
          const enter = event.inputType === "insertParagraph";
          if (!view.editable || !(key || enter || TYPED_TEXT.has(event.inputType))) return false;
          readEarlierChanges(view);
          if (enter) {
            if (!pressKey(view, ENTER)) return false;
            event.preventDefault();
            return true;
          }
          const { doc, selection } = view.state;
          if (!key) {
            // 打字替换跨段落的选区：先由编辑器删掉选中的内容，浏览器只在光标处写字。
            if (!selection.empty && !inOneTextblock(doc, selection.from, selection.to)) {
              view.dispatch(view.state.tr.deleteSelection().scrollIntoView());
            }
            return false;
          }
          const target = selectionToDelete(view, event, key.key === "Backspace");
          if (!target) return false;
          event.preventDefault();
          wait(view, key, target);
          return true;
        },
      },
    },
  });
}

export const SoftKeyboardExtension = Extension.create({
  name: "nowenSoftKeyboard",
  // 要先于其他插件收到 ProseMirror 猜出来的按键。
  priority: 1000,
  addProseMirrorPlugins() {
    return /Android \d/.test(navigator.userAgent) ? [createCompositionPlugin(), createSoftKeyboardPlugin()] : [];
  },
});
