import { Annotation, ChangeSet, Transaction, type Compartment, type Extension } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import { YSyncConfig, yRemoteSelections, yRemoteSelectionsTheme, ySyncFacet } from "y-codemirror.next";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";
import {
  applyCodeMirrorChangesToYText,
  collectCodeMirrorTextChanges,
  yTextDeltaToCodeMirrorChanges,
  type MarkdownTextChange,
} from "@/lib/markdownYTextSync";
import { applyTextChanges, changedCharacters, textChanges } from "@/lib/textChanges";

const unixLines = (text: string) => (text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text);

/**
 * 编辑器里还没进共享文档的修改，换算成对共享文档的改动。
 * knownTexts 是编辑器载入过和送出过的正文，新的在前：和共享文档相差最少的那一份，就是服务器已经有的那一份。
 */
function typingForSharedText(typed: string, knownTexts: readonly string[], shared: string): MarkdownTextChange[] {
  let base = typed;
  let least = Infinity;
  for (const text of new Set(knownTexts.map(unixLines))) {
    const difference = changedCharacters(text, shared);
    if (difference < least) [base, least] = [text, difference];
  }
  const mine = ChangeSet.of(textChanges(base, typed), base.length);
  const theirs = ChangeSet.of(textChanges(base, shared), base.length);
  return collectCodeMirrorTextChanges(mine.map(theirs, true)).flatMap((change) => {
    // 保存后服务端在行尾补了编号，这里又接着换行往下写：编号留在原来那一行。
    const lineEnd = change.from === change.to ? change.insert.indexOf("\n") : -1;
    const marker = lineEnd < 0 ? null : /^[ \t]\^blk_[\w-]+(?=\n|$)/.exec(shared.slice(change.from, change.from + 120));
    if (!marker) return [change];
    const after = change.from + marker[0].length;
    return [
      { ...change, insert: change.insert.slice(0, lineEnd) },
      { from: after, to: after, insert: change.insert.slice(lineEnd) },
    ];
  });
}

/** 编辑器把一次换行算一个字，\r\n 在共享文档里占两个，后面的字就都错开了。旧服务器会留下这样的正文。 */
function removeCarriageReturns(text: Y.Text, origin?: unknown): void {
  const content = text.toString();
  text.doc!.transact(() => {
    for (let at = content.lastIndexOf("\r\n"); at >= 0; at = at ? content.lastIndexOf("\r\n", at - 1) : -1) text.delete(at, 1);
  }, origin);
}

const fromSharedText = Annotation.define<boolean>();
const othersEdit = [fromSharedText.of(true), Transaction.addToHistory.of(false), Transaction.remote.of(true)];

/** 编辑器和共享文档双向同步。别人的修改不进撤销记录，撤销只退回本页写的字。 */
export function sharedMarkdownText(text: Y.Text, awareness?: Awareness | null): Extension {
  const config = new YSyncConfig(text, awareness);
  config.undoManager.destroy(); // 库自带的一套撤销用不上，编辑器自己有。
  const sync = ViewPlugin.define((view) => {
    const receive = (event: Y.YTextEvent, transaction: Y.Transaction) => {
      if (transaction.origin === config) return;
      const lengthBefore = event.delta.reduce(
        (length, part) => length + (part.delete ?? 0) - (typeof part.insert === "string" ? part.insert.length : 0),
        text.length,
      );
      const changes = lengthBefore === view.state.doc.length ? yTextDeltaToCodeMirrorChanges(event.delta) : null;
      view.dispatch({
        changes: changes ?? textChanges(view.state.doc.toString(), unixLines(text.toString())),
        annotations: othersEdit,
      });
    };
    text.observe(receive);
    return {
      update(update: ViewUpdate) {
        for (const transaction of update.transactions) {
          if (!transaction.docChanged || transaction.annotation(fromSharedText)) continue;
          if (transaction.startState.doc.length !== text.length) removeCarriageReturns(text, config);
          applyCodeMirrorChangesToYText({ changes: transaction.changes, yDoc: text.doc!, yText: text, origin: config });
        }
      },
      destroy() { text.unobserve(receive); },
    };
  });
  return awareness ? [ySyncFacet.of(config), sync, yRemoteSelectionsTheme, yRemoteSelections] : [sync];
}

/**
 * 打开着的编辑器接上共享文档：先把已经写下、共享文档还没有的字合进去，再换成合好的正文。
 * 编辑器不重建，光标、滚动位置和撤销记录都还在。
 */
export function joinSharedMarkdownText({ view, compartment, text, awareness, knownTexts }: {
  view: EditorView;
  compartment: Compartment;
  text: Y.Text;
  awareness?: Awareness | null;
  knownTexts: readonly string[];
}): void {
  const typed = view.state.doc.toString();
  const typing = typed === text.toString() ? [] : typingForSharedText(typed, knownTexts, unixLines(text.toString()));
  if (typing.length) {
    text.doc!.transact(() => {
      removeCarriageReturns(text);
      applyTextChanges(text, typing);
    });
  }
  view.dispatch({
    changes: textChanges(typed, unixLines(text.toString())),
    effects: compartment.reconfigure(sharedMarkdownText(text, awareness)),
    annotations: othersEdit,
  });
}
