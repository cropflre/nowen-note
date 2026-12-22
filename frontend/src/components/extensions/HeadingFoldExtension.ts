import { Extension, type Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import i18n from "i18next";
import { readHeadingFolds, writeHeadingFolds } from "@/lib/headingFoldMemory";

/**
 * 标题折叠：点标题左侧的小箭头，收起下一个同级或更高级标题之前的内容。
 *
 * 折叠只是本机的显示状态，不改正文、不触发保存，也不同步到其他设备。
 * 只处理正文最外层的标题；折叠框、分栏、表格里的标题不参与。
 *
 * 收起的内容仍在文档里，为了不让用户在看不见的地方改动正文：
 *   - 光标或选区进到里面就展开；
 *   - 编辑让收起的内容变多或变少（删掉后面的标题、往里插入、并进标题……）也展开。
 */

const FOLD_ATTRIBUTE = "data-heading-fold";
const HIDDEN_ATTRIBUTE = "data-heading-fold-hidden";

/** 标题在 pos，它管辖的内容是 [from, to)。 */
interface HeadingSection {
  pos: number;
  from: number;
  to: number;
  blockId: string | null;
}

interface HeadingFoldState {
  /** 下面有内容、可以折叠的标题。 */
  sections: HeadingSection[];
  /** 其中已经折叠的。 */
  folded: HeadingSection[];
  decorations: DecorationSet;
}

type HeadingFoldAction =
  | { type: "toggle"; pos: number }
  | { type: "reveal"; pos: number }
  | { type: "restore"; blockIds: string[] };

const headingFoldPluginKey = new PluginKey<HeadingFoldState>("headingFold");

const isBlank = (node: ProseMirrorNode) => node.type.name === "paragraph" && node.content.size === 0;

function headingSections(doc: ProseMirrorNode): HeadingSection[] {
  const sections: Array<HeadingSection & { level: number; blank: boolean }> = [];
  const open: typeof sections = [];
  doc.forEach((node, pos) => {
    const level = node.type.name === "heading" ? Number(node.attrs.level) : 0;
    while (level && open.length && open[open.length - 1].level >= level) open.pop();
    const end = pos + node.nodeSize;
    for (const section of open) {
      section.to = end;
      section.blank = section.blank && isBlank(node);
    }
    if (level) {
      const section = { pos, from: end, to: end, blockId: node.attrs.blockId || null, level, blank: true };
      sections.push(section);
      open.push(section);
    }
  });
  return sections.filter((section) => !section.blank);
}

const hides = (section: HeadingSection, pos: number) => pos >= section.from && pos < section.to;

/** 选区有一头落在收起的内容里。从标题或更前面整段跨过去（全选、拖动整节）不算。 */
function isSelectionInside({ from, to }: Selection, doc: ProseMirrorNode, section: HeadingSection): boolean {
  if (from >= section.to || to <= section.from) return false;
  return from >= section.from || to < Selection.near(doc.resolve(section.to), -1).to;
}

/** 编辑之后这一节挪到了哪里：先按位置跟；标题整段被替换或拖走时，按块编号找回。 */
function followSection(section: HeadingSection, sections: HeadingSection[], tr: Transaction): HeadingSection | undefined {
  const start = tr.mapping.mapResult(section.pos + 1);
  if (start.deletedAcross) {
    return section.blockId ? sections.find(({ blockId }) => blockId === section.blockId) : undefined;
  }
  const $start = tr.doc.resolve(start.pos);
  return $start.depth ? sections.find(({ pos }) => pos === $start.before(1)) : undefined;
}

/** 整篇换正文（打开笔记、同步来新版本）和插件的自动修补（补块编号、补末尾空行）不算用户编辑，不弹开折叠。 */
const isUserEdit = (tr: Transaction) => !tr.getMeta("preventUpdate") && !tr.getMeta("appendedTransaction");

function drawFolds(mapped: DecorationSet, doc: ProseMirrorNode, sections: HeadingSection[], folded: HeadingSection[]): DecorationSet {
  const sectionAt = new Map(sections.map((section) => [section.pos, section]));
  const next: Decoration[] = [];
  let hiddenUntil = 0;
  doc.forEach((node, pos) => {
    const add = (attribute: string, value: string) => next.push(
      Decoration.node(pos, pos + node.nodeSize, { [attribute]: value }, { fold: attribute + value }),
    );
    const section = sectionAt.get(pos);
    const closed = section !== undefined && folded.includes(section);
    if (section) add(FOLD_ATTRIBUTE, closed ? "closed" : "open");
    if (pos < hiddenUntil) add(HIDDEN_ATTRIBUTE, "");
    if (closed) hiddenUntil = Math.max(hiddenUntil, section.to);
  });
  // 普通打字不会改变标题和折叠，沿用映射后的装饰；整套重建在长文里每个字都要多花几毫秒。
  const current = mapped.find();
  const unchanged = current.length === next.length && next.every((decoration, index) => (
    decoration.from === current[index].from
    && decoration.to === current[index].to
    && decoration.spec.fold === current[index].spec.fold
  ));
  return unchanged ? mapped : DecorationSet.create(doc, next);
}

function applyFolds(tr: Transaction, previous: HeadingFoldState): HeadingFoldState {
  const action = tr.getMeta(headingFoldPluginKey) as HeadingFoldAction | undefined;
  if (!action && !tr.docChanged && !tr.selectionSet) return previous;

  const userEdit = isUserEdit(tr);
  const sections = tr.docChanged ? headingSections(tr.doc) : previous.sections;
  const folded = new Set<HeadingSection>();
  for (const section of previous.folded) {
    const next = tr.docChanged ? followSection(section, sections, tr) : section;
    if (next && (!userEdit || next.to - next.from === section.to - section.from)) folded.add(next);
  }

  if (action?.type === "toggle") {
    const target = sections.find(({ pos }) => pos === action.pos);
    if (target && !folded.delete(target)) folded.add(target);
  } else if (action?.type === "reveal") {
    folded.forEach((section) => { if (hides(section, action.pos)) folded.delete(section); });
  } else if (action?.type === "restore") {
    folded.clear();
    for (const section of sections) if (section.blockId && action.blockIds.includes(section.blockId)) folded.add(section);
  }
  if (userEdit) {
    folded.forEach((section) => { if (isSelectionInside(tr.selection, tr.doc, section)) folded.delete(section); });
  }

  if (!tr.docChanged && folded.size === previous.folded.length && previous.folded.every((section) => folded.has(section))) {
    return previous;
  }
  const nextFolded = sections.filter((section) => folded.has(section));
  return {
    sections,
    folded: nextFolded,
    decorations: drawFolds(previous.decorations.map(tr.mapping, tr.doc), tr.doc, sections, nextFolded),
  };
}

/** 收起之前先把光标挪到标题末尾，否则它会留在看不见的内容里。 */
function dispatchFold(view: EditorView, action: HeadingFoldAction, closing: HeadingSection[]): void {
  const { tr } = view.state;
  const around = closing.find((section) => isSelectionInside(tr.selection, tr.doc, section));
  if (around) tr.setSelection(TextSelection.create(tr.doc, around.from - 1));
  // 折叠不是编辑，不能顺带让编辑器在末尾补空行，否则只是折叠一下也会存一次笔记。
  view.dispatch(tr.setMeta(headingFoldPluginKey, action).setMeta("skipTrailingNode", true));
}

/** 箭头画在标题左边界之外（见 dragHandle.css）：点到了标题，横坐标又在左边界以左，就是点中了箭头。 */
function sectionOfArrow(view: EditorView, event: MouseEvent): HeadingSection | undefined {
  const heading = event.target as Element;
  if (
    event.button !== 0
    || heading.parentElement !== view.dom
    || !heading.hasAttribute(FOLD_ATTRIBUTE)
    || event.clientX >= heading.getBoundingClientRect().left
  ) return undefined;
  const pos = view.posAtDOM(heading, 0) - 1;
  return headingFoldPluginKey.getState(view.state)?.sections.find((section) => section.pos === pos);
}

const isFolded = (state: EditorState, section: HeadingSection) => (
  headingFoldPluginKey.getState(state)?.folded.includes(section) ?? false
);

export const HeadingFoldExtension = Extension.create({
  name: "headingFold",

  addProseMirrorPlugins() {
    return [
      new Plugin<HeadingFoldState>({
        key: headingFoldPluginKey,
        state: {
          init: (_config, { doc }) => {
            const sections = headingSections(doc);
            return { sections, folded: [], decorations: drawFolds(DecorationSet.empty, doc, sections, []) };
          },
          apply: applyFolds,
        },
        props: {
          decorations: (state) => headingFoldPluginKey.getState(state)?.decorations,
          handleDOMEvents: {
            // 点箭头不抢焦点、不移动光标，手机上也不弹键盘。
            mousedown: (view, event) => {
              if (!sectionOfArrow(view, event)) return false;
              event.preventDefault();
              return true;
            },
            click: (view, event) => {
              const section = sectionOfArrow(view, event);
              if (!section) return false;
              dispatchFold(view, { type: "toggle", pos: section.pos }, isFolded(view.state, section) ? [] : [section]);
              return true;
            },
            // 箭头是伪元素，不能自带 title，只好在鼠标移上去时借编辑器根节点显示。
            mousemove: (view, event) => {
              const section = sectionOfArrow(view, event);
              const title = section ? i18n.t(isFolded(view.state, section) ? "tiptap.expandHeading" : "tiptap.collapseHeading") : "";
              if (view.dom.title !== title) view.dom.title = title;
              return false;
            },
          },
        },
      }),
    ];
  },
});

/** 折叠中的标题管辖的整节；没有折叠时返回 null。 */
export function foldedHeadingSection(state: EditorState, pos: number): Pick<HeadingSection, "pos" | "from" | "to"> | null {
  return headingFoldPluginKey.getState(state)?.folded.find((section) => section.pos === pos) ?? null;
}

/** 跳到某处之前先展开挡住它的折叠；目标本来就看得见时什么都不做。 */
export function revealFoldedPosition(view: EditorView, pos: number): void {
  if (headingFoldPluginKey.getState(view.state)?.folded.some((section) => hides(section, pos))) {
    dispatchFold(view, { type: "reveal", pos }, []);
  }
}

/** 同上，供只拿得到页面元素的跳转使用（块引用、脚注、批注）。 */
export function revealFoldedContent(target: Node | null | undefined): void {
  const element = target?.nodeType === Node.ELEMENT_NODE ? target as Element : target?.parentElement;
  const block = element?.closest(`[${HIDDEN_ATTRIBUTE}]`);
  const view = (block?.parentElement as { editor?: Editor } | null | undefined)?.editor?.view;
  if (block && view) revealFoldedPosition(view, view.posAtDOM(block, 0));
}

/** 恢复这篇笔记上次在本机的折叠，之后有变化就记下来。返回停止记录的函数。 */
export function rememberHeadingFolds(editor: Editor, noteId: string): () => void {
  const foldedIds = () => (headingFoldPluginKey.getState(editor.state)?.folded ?? [])
    .flatMap(({ blockId }) => blockId ?? []);

  const blockIds = readHeadingFolds(noteId);
  const current = headingFoldPluginKey.getState(editor.state);
  if (current && (blockIds.length || current.folded.length)) {
    const closing = current.sections.filter(({ blockId }) => blockId && blockIds.includes(blockId));
    dispatchFold(editor.view, { type: "restore", blockIds }, closing);
  }

  let saved = foldedIds().join();
  const save = () => {
    const next = foldedIds();
    if (next.join() === saved) return;
    saved = next.join();
    writeHeadingFolds(noteId, next);
  };
  editor.on("transaction", save);
  return () => { editor.off("transaction", save); };
}
