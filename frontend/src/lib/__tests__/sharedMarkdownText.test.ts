import { history, redo, undo } from "@codemirror/commands";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { joinSharedMarkdownText, sharedMarkdownText } from "@/lib/sharedMarkdownText";
import { replaceSharedText, textChanges } from "@/lib/textChanges";
import type { MarkdownTextChange } from "@/lib/markdownYTextSync";

const views: EditorView[] = [];
afterEach(() => { for (const view of views.splice(0)) view.destroy(); });

const applied = (text: string, changes: MarkdownTextChange[]) => [...changes].reverse()
  .reduce((result, change) => result.slice(0, change.from) + change.insert + result.slice(change.to), text);

/** 可重复的随机数。 */
function randomFrom(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state % limit;
  };
}

function sharedDoc(text: string) {
  const doc = new Y.Doc();
  doc.getText("content").insert(0, text);
  return doc;
}

/** 两个浏览器各有一份共享文档，互相转发更新。 */
function connect(left: Y.Doc, right: Y.Doc) {
  Y.applyUpdate(right, Y.encodeStateAsUpdate(left), "remote");
  Y.applyUpdate(left, Y.encodeStateAsUpdate(right), "remote");
  left.on("update", (update: Uint8Array, origin: unknown) => { if (origin !== "remote") Y.applyUpdate(right, update, "remote"); });
  right.on("update", (update: Uint8Array, origin: unknown) => { if (origin !== "remote") Y.applyUpdate(left, update, "remote"); });
}

function openEditor(doc: Y.Doc) {
  const text = doc.getText("content");
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc: text.toString(), extensions: [sharedMarkdownText(text, new Awareness(doc)), history()] }),
  });
  views.push(view);
  return view;
}

/** 编辑器显示 typed、共享文档是 shared 时接上，返回两边合成的正文。 */
function join(typed: string, known: string[], shared: string, cursor = typed.length) {
  const doc = sharedDoc(shared);
  const text = doc.getText("content");
  const compartment = new Compartment();
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc: typed, selection: { anchor: cursor }, extensions: [compartment.of([]), history()] }),
  });
  views.push(view);
  joinSharedMarkdownText({ view, compartment, text, knownTexts: known });
  expect(view.state.doc.toString()).toBe(text.toString().replace(/\r\n/g, "\n"));
  return { view, text, merged: text.toString() };
}

describe("textChanges", () => {
  it("turns one text into the other for any pair of texts", () => {
    const next = randomFrom(7);
    const words = ["第一段", "second", "😀", "🧑‍💻", "", "- 列表", "表格 | 甲", "第一段"];
    const line = () => words[next(words.length)] + words[next(words.length)] + (next(3) === 0 ? ` ^blk_${next(40)}` : "");
    for (let round = 0; round < 400; round += 1) {
      const from = Array.from({ length: next(9) }, line);
      const to = from.flatMap((text) => {
        const action = next(6);
        if (action === 0) return [];
        if (action === 1) return [text, line()];
        if (action === 2) return [`${text}改`];
        if (action === 3) return [`${text} ^blk_${next(40)}`];
        return [text];
      });
      if (next(5) === 0) to.reverse();
      const [before, after] = [from.join("\n"), to.join("\n")];
      const changes = textChanges(before, after);
      expect(applied(before, changes)).toBe(after);
      changes.forEach((change, index) => {
        expect(change.from).toBeLessThanOrEqual(change.to);
        if (index) expect(change.from).toBeGreaterThanOrEqual(changes[index - 1].to);
      });
    }
  });

  it("only adds the markers when every paragraph received one", () => {
    const before = "甲\n\n乙\n\n丙";
    expect(textChanges(before, "甲 ^blk_1\n\n乙 ^blk_2\n\n丙 ^blk_3")).toEqual([
      { from: 1, to: 1, insert: " ^blk_1" },
      { from: 4, to: 4, insert: " ^blk_2" },
      { from: 7, to: 7, insert: " ^blk_3" },
    ]);
  });
});

describe("replaceSharedText", () => {
  it("DCC-004: 只改有差别的地方，别人同时写下的字留在原来的位置", () => {
    const here = sharedDoc("第一段\n\n第二段\n\n第三段");
    const there = new Y.Doc();
    Y.applyUpdate(there, Y.encodeStateAsUpdate(here));
    there.getText("content").insert("第一段".length, "，别人正在写");
    replaceSharedText(here.getText("content"), "第一段\n\n第二段改过\n\n第三段\n\n第四段");
    Y.applyUpdate(here, Y.encodeStateAsUpdate(there));
    expect(here.getText("content").toString()).toBe("第一段，别人正在写\n\n第二段改过\n\n第三段\n\n第四段");
  });
});

describe("joinSharedMarkdownText", () => {
  it("DCC-002: text typed before the collaboration connected goes into the shared document", () => {
    const { merged, view } = join("正文，刚写的一句", ["正文"], "正文");
    expect(merged).toBe("正文，刚写的一句");
    expect(view.state.selection.main.head).toBe(merged.length);
  });

  it("DCC-004: keeps both what was typed here and what others changed meanwhile", () => {
    expect(join("甲\n\n乙，本页写的", ["甲\n\n乙"], "甲，同事写的 ^blk_1\n\n乙 ^blk_2").merged)
      .toBe("甲，同事写的 ^blk_1\n\n乙，本页写的 ^blk_2");
    // 两边改了同一个词：都留着，不替用户选。
    const { merged } = join("今天开会", ["明天开会"], "后天开会");
    expect(merged).toContain("今");
    expect(merged).toContain("后");
  });

  it("takes the shared text when nothing was typed here", () => {
    expect(join("旧的缓存", ["旧的缓存"], "服务器上的新正文").merged).toBe("服务器上的新正文");
  });

  it("DCC-004: text already stored through a normal save is not added twice", () => {
    const opened = "开头";
    const saved = "开头，第一句";
    // 第一句已经由普通保存送到服务器，服务端还补了段落编号；之后又写了第二句。
    expect(join("开头，第一句，第二句", [saved, opened], "开头，第一句 ^blk_1").merged).toBe("开头，第一句，第二句 ^blk_1");
    expect(join(saved, [saved, opened], "开头，第一句 ^blk_1").merged).toBe("开头，第一句 ^blk_1");
    // 普通保存被拒绝，服务器上还是打开时的正文：两句都要送过去。
    expect(join("开头，第一句，第二句", [saved, opened], opened).merged).toBe("开头，第一句，第二句");
  });

  it("keeps a paragraph's marker with its paragraph when typing went on in the next line", () => {
    expect(join("第一行，补充\n第二行", ["第一行"], "第一行 ^blk_1").merged).toBe("第一行，补充 ^blk_1\n第二行");
  });

  it("keeps the cursor in the paragraph it was in", () => {
    const { view, merged } = join("甲\n\n乙\n\n丙", ["甲\n\n乙\n\n丙"], "新的开头\n\n甲 ^blk_1\n\n乙 ^blk_2\n\n丙 ^blk_3", 4);
    expect(merged.slice(0, view.state.selection.main.head).endsWith("乙")).toBe(true);
  });

  it("undo still takes back what was typed before the collaboration connected", () => {
    const doc = sharedDoc("正文 ^blk_1");
    const text = doc.getText("content");
    const compartment = new Compartment();
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: "正文", extensions: [compartment.of([]), history()] }),
    });
    views.push(view);
    view.dispatch({ changes: { from: 2, insert: "，写错的" }, userEvent: "input.type" });
    joinSharedMarkdownText({ view, compartment, text, knownTexts: ["正文"] });
    expect(text.toString()).toBe("正文，写错的 ^blk_1");
    undo(view);
    expect(text.toString()).toBe("正文 ^blk_1");
  });

  it("DCC-004: Windows line endings left in the shared document do not move what is typed next", () => {
    const windows = "第一行\r\n第二行\r\n第三行";
    const { view, text } = join("第一行\n第二行\n第三行", [windows], windows);
    expect(text.toString()).toBe(windows); // 只是打开，不改共享文档
    text.insert(text.length, "，同事写的");
    expect(view.state.doc.toString()).toBe("第一行\n第二行\n第三行，同事写的");
    view.dispatch({ changes: { from: 7, insert: "，接着写" } });
    expect(text.toString()).toBe("第一行\n第二行，接着写\n第三行，同事写的");
    expect(view.state.doc.toString()).toBe(text.toString());

    // 打开后、接上之前就写了字，也不会错位。
    expect(join("第一行\n第二行\n第三行，先写的", [windows], windows).merged).toBe("第一行\n第二行\n第三行，先写的");
  });
});

describe("sharedMarkdownText", () => {
  it("DCC-004: undo only takes back this page's own typing", () => {
    const [mine, theirs] = [sharedDoc("第一行\n第二行"), new Y.Doc()];
    connect(mine, theirs);
    const [here, there] = [openEditor(mine), openEditor(theirs)];

    here.dispatch({ changes: { from: 3, insert: "我写的" }, userEvent: "input.type" });
    there.dispatch({ changes: { from: there.state.doc.length, insert: "同事写的" }, userEvent: "input.type" });
    expect(here.state.doc.toString()).toBe("第一行我写的\n第二行同事写的");

    undo(here);
    expect(here.state.doc.toString()).toBe("第一行\n第二行同事写的");
    expect(there.state.doc.toString()).toBe("第一行\n第二行同事写的");
    expect(undo(here)).toBe(false);
    redo(here);
    expect(there.state.doc.toString()).toBe("第一行我写的\n第二行同事写的");
  });

  it("keeps two editors identical while both are being edited", () => {
    const next = randomFrom(11);
    const [mine, theirs] = [sharedDoc("甲乙丙丁\n戊己庚辛"), new Y.Doc()];
    connect(mine, theirs);
    const editors = [openEditor(mine), openEditor(theirs)];
    for (let round = 0; round < 300; round += 1) {
      const view = editors[next(2)];
      const length = view.state.doc.length;
      if (next(8) === 0) { undo(view); continue; }
      const from = next(length + 1);
      const to = Math.min(length, from + next(4));
      const second = Math.min(length, to + next(5));
      view.dispatch({
        changes: next(3) === 0
          ? [{ from, to, insert: "改\n" }, { from: second, insert: "二" }]
          : { from, to, insert: ["字", "\n", "", "词语"][next(4)] },
        userEvent: "input.type",
      });
      expect(editors[1].state.doc.toString()).toBe(editors[0].state.doc.toString());
      expect(mine.getText("content").toString()).toBe(editors[0].state.doc.toString());
      expect(theirs.getText("content").toString()).toBe(editors[1].state.doc.toString());
    }
  });

  it("keeps this page's cursor where it was when text arrives before it", () => {
    const [mine, theirs] = [sharedDoc("第一行\n第二行"), new Y.Doc()];
    connect(mine, theirs);
    const [here, there] = [openEditor(mine), openEditor(theirs)];
    here.dispatch({ selection: { anchor: 5 } });
    there.dispatch({ changes: { from: 0, insert: "新开头\n" } });
    expect(here.state.selection.main.head).toBe(9);
  });
});
