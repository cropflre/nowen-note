import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Editor, type JSONContent } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyCodeMirrorLineEdits, revealCodeMirrorLines, revealPreviewLines } from "@/lib/codeMirrorLineEdits";
import { subscribeEditorContentChanged } from "@/lib/editorContentEvents";
import { applyLineEditsToText, changedMiddle, checkLineEdits, type EditorLineEdit } from "@/lib/editorLineModel";
import { projectMarkdownForUser } from "@/lib/markdownUserContent";
import { parseMarkdownLines, parseRichTextLines } from "@/lib/novelEngine";
import { applyTiptapLineEdits, readTiptapLines, revealTiptapLines, watchTiptapContent } from "@/lib/tiptapLineEdits";

const text = (line: number, column: number, expected: string, replacement: string): EditorLineEdit => (
  { type: "text", line, column, expected, replacement }
);
const lines = (startLine: number, expected: string[], insert: string[]): EditorLineEdit => (
  { type: "lines", startLine, expected, insert }
);

describe("行编辑：纯文本", () => {
  const source = "第一行\n第二行\n第三行";

  it("同一行多处替换、整行替换和增删一起生效", () => {
    expect(applyLineEditsToText("甲乙丙丁\n要删的\n尾行", [
      lines(2, ["要删的"], []),
      text(1, 4, "丁", "D"),
      text(1, 1, "甲", ""),
      lines(4, [], ["", "新的一段"]),
    ])).toBe("乙丙D\n尾行\n\n新的一段");
  });

  it("删除首行、末行和全部行时不残留多余换行", () => {
    expect(applyLineEditsToText(source, [lines(1, ["第一行"], [])])).toBe("第二行\n第三行");
    expect(applyLineEditsToText(source, [lines(3, ["第三行"], [])])).toBe("第一行\n第二行");
    expect(applyLineEditsToText(source, [lines(1, source.split("\n"), [])])).toBe("");
    expect(applyLineEditsToText("", [lines(1, [""], ["开头", "正文"])])).toBe("开头\n正文");
  });

  it("在开头、中间和末尾插入", () => {
    expect(applyLineEditsToText(source, [lines(1, [], ["零"])])).toBe("零\n第一行\n第二行\n第三行");
    expect(applyLineEditsToText(source, [lines(3, [], ["二点五"])])).toBe("第一行\n第二行\n二点五\n第三行");
    expect(applyLineEditsToText(source, [lines(4, [], ["四"])])).toBe("第一行\n第二行\n第三行\n四");
  });

  it("保留 CRLF，其他行一个字节不动", () => {
    expect(applyLineEditsToText("甲\r\n乙\r\n丙", [lines(2, ["乙"], ["乙一", "乙二"]), text(3, 1, "丙", "丁")]))
      .toBe("甲\r\n乙一\r\n乙二\r\n丁");
  });

  it("原文对不上、越界、重叠或替换文本含换行时整体拒绝", () => {
    const rows = source.split("\n");
    const rejected: EditorLineEdit[][] = [
      [text(1, 1, "第二", "x")],
      [text(9, 1, "第", "x")],
      [text(1, 0, "第", "x")],
      [text(1, 1, "第一行多了", "x")],
      [text(1, 1, "第一", "x"), text(1, 2, "一行", "y")],
      [text(2, 1, "第", "x"), lines(2, ["第二行"], [])],
      [lines(1, ["第一行", "第二行"], []), lines(2, ["第二行"], [])],
      [lines(5, [], ["x"])],
      [text(1, 1, "第", "甲\n乙")],
      // 一处对、一处错：对的那处也不能写
      [text(1, 1, "第", "x"), text(2, 1, "三", "y")],
    ];
    for (const edits of rejected) {
      expect(checkLineEdits(rows, edits)).toBeNull();
      expect(applyLineEditsToText(source, edits)).toBeNull();
    }
  });

  it("只取真正变化的中段，且不切开代理对", () => {
    expect(changedMiddle("他缓缓站起身。", "他站起身。")).toEqual({ start: 1, removed: "缓缓", inserted: "" });
    expect(changedMiddle("aa", "aaa")).toEqual({ start: 2, removed: "", inserted: "a" });
    const grin = String.fromCodePoint(0x1f600);
    const beam = String.fromCodePoint(0x1f601);
    expect(changedMiddle(`笑${grin}了`, `笑${beam}了`)).toEqual({ start: 1, removed: grin, inserted: beam });
    // 低位代理相同、高位不同
    const left = String.fromCodePoint(0x1f600);
    const right = String.fromCodePoint(0x1fa00);
    expect(changedMiddle(left, right)).toEqual({ start: 0, removed: left, inserted: right });
  });
});

describe("行编辑：CodeMirror", () => {
  let view: EditorView | null = null;
  const create = (doc: string, readOnly = false) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    view = new EditorView({
      parent: host,
      state: EditorState.create({ doc, extensions: [history(), EditorState.readOnly.of(readOnly)] }),
    });
    return view;
  };
  afterEach(() => {
    view?.destroy();
    view = null;
    document.body.innerHTML = "";
  });

  it("多处改动是一步撤销，且不与之前的输入合并", () => {
    const editor = create("# 第一章\n\n他不禁愣住。\n她缓缓转身。");
    editor.dispatch({ changes: { from: editor.state.doc.length, insert: "！" }, userEvent: "input.type" });
    const typed = editor.state.doc.toString();
    expect(applyCodeMirrorLineEdits(editor, [
      text(3, 2, "不禁", ""),
      lines(4, ["她缓缓转身。！"], ["她转身。", "", "门开了。"]),
    ])).toBe(true);
    expect(editor.state.doc.toString()).toBe("# 第一章\n\n他愣住。\n她转身。\n\n门开了。");
    expect(undo(editor)).toBe(true);
    expect(editor.state.doc.toString()).toBe(typed);
  });

  it("正文已变化或只读时不写入", () => {
    const editor = create("他不禁愣住。");
    expect(applyCodeMirrorLineEdits(editor, [text(1, 3, "不禁", "")])).toBe(false);
    expect(editor.state.doc.toString()).toBe("他不禁愣住。");
    editor.destroy();
    const locked = create("他不禁愣住。", true);
    expect(applyCodeMirrorLineEdits(locked, [text(1, 2, "不禁", "")])).toBe(false);
  });

  it("协同模式前后都切断撤销合并", () => {
    const stopCapturing = vi.fn();
    expect(applyCodeMirrorLineEdits(create("他不禁愣住。"), [text(1, 2, "不禁", "")], { stopCapturing })).toBe(true);
    expect(stopCapturing).toHaveBeenCalledTimes(2);
  });

  it("定位时选中命中片段；没有列信息时选中整段行", () => {
    const editor = create("甲\n他不禁愣住。\n丙丙");
    expect(revealCodeMirrorLines(editor, { startLine: 2, column: 2, length: 2 })).toBe(true);
    const { main } = editor.state.selection;
    expect(editor.state.sliceDoc(main.from, main.to)).toBe("不禁");
    expect(revealCodeMirrorLines(editor, { startLine: 2, endLine: 3 })).toBe(true);
    expect(editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to)).toBe("他不禁愣住。\n丙丙");
    expect(revealCodeMirrorLines(editor, { startLine: 9 })).toBe(false);
  });

  it("行尾隐藏的块编号不参与核对和选中；改写、拆段后留在原段，删段时一起删掉", () => {
    const id = (n: number) => `^blk_0000000${n}-1111-4222-8333-444444444444`;
    const doc = `他不禁愣住。 ${id(1)}\n\n她缓缓转身。 ${id(2)}\n\n\`\`\`\n码\n\`\`\`\n${id(3)}\n\n多余的一段。 ${id(4)}`;
    const editor = create(doc);
    expect(applyCodeMirrorLineEdits(editor, [
      text(1, 2, "不禁", ""),
      lines(3, ["她缓缓转身。"], ["她转身。", "", "门开了。"]),
      lines(9, ["", "多余的一段。"], []),
    ])).toBe(true);
    expect(editor.state.doc.toString())
      .toBe(`他愣住。 ${id(1)}\n\n她转身。 ${id(2)}\n\n门开了。\n\n\`\`\`\n码\n\`\`\`\n${id(3)}`);
    expect(undo(editor)).toBe(true);
    expect(editor.state.doc.toString()).toBe(doc);

    expect(applyCodeMirrorLineEdits(editor, [lines(1, [], ["开头。"]), lines(11, [], ["结尾。"])])).toBe(true);
    expect(editor.state.doc.toString()).toBe(`开头。\n${doc}\n结尾。`);

    expect(revealCodeMirrorLines(editor, { startLine: 4 })).toBe(true);
    const { main } = editor.state.selection;
    expect(editor.state.sliceDoc(main.from, main.to)).toBe("她缓缓转身。");
  });

  it("手机阅读模式只有预览：滚到渲染后的同一段、选中命中片段并闪一下", () => {
    const id = (n: number) => ` ^blk_0000000${n}-1111-4222-8333-444444444444`;
    const source = `# 第一章${id(1)}\n\n他不禁愣住。${id(2)}\n\n门外**缓缓**亮起灯。\n雨停了。${id(3)}`;
    const shown = projectMarkdownForUser(source);
    const preview = document.createElement("div");
    preview.innerHTML = `<h1 data-md-pos="0">第一章</h1>
      <p data-md-pos="${shown.indexOf("他不禁")}">他不禁愣住。</p>
      <p data-md-pos="${shown.indexOf("门外")}">门外<strong>缓缓</strong>亮起灯。\n雨停了。</p>`;
    document.body.appendChild(preview);
    const [first, second] = Array.from(preview.querySelectorAll("p"));
    const scrolled = vi.fn();
    first.scrollIntoView = () => scrolled("first");
    second.scrollIntoView = () => scrolled("second");
    const editor = create(source);
    const selected = () => String(window.getSelection());

    expect(revealPreviewLines(preview, editor, { startLine: 3, column: 2, length: 2 })).toBe(true);
    expect(scrolled).toHaveBeenLastCalledWith("first");
    expect(first.className).toBe("block-link-highlight");
    expect(selected()).toBe("不禁");
    // 命中在行内样式里，或在同一段的下一行
    expect(revealPreviewLines(preview, editor, { startLine: 5, column: 5, length: 2 })).toBe(true);
    expect(scrolled).toHaveBeenLastCalledWith("second");
    expect(selected()).toBe("缓缓");
    expect(revealPreviewLines(preview, editor, { startLine: 6, column: 1, length: 3 })).toBe(true);
    expect(scrolled).toHaveBeenLastCalledWith("second");
    expect(selected()).toBe("雨停了");

    expect(revealPreviewLines(preview, editor, { startLine: 99 })).toBe(false);
  });

  it("行模型与编辑器行号一致", () => {
    const doc = "---\ntitle: 书\n---\n# 第一章\n\n正文。\n```\n代码\n```\n末尾。";
    const editor = create(doc);
    const parsed = parseMarkdownLines(editor.state.doc.toString());
    expect(parsed).toHaveLength(editor.state.doc.lines);
    parsed.forEach((line, index) => expect(line.text).toBe(editor.state.doc.line(index + 1).text));
  });
});

describe("行编辑：Tiptap", () => {
  let editor: Editor | null = null;
  const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", ...(content.length ? { content } : {}) });
  const t = (value: string, ...marks: string[]): JSONContent => (
    { type: "text", text: value, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) }
  );
  const br: JSONContent = { type: "hardBreak" };
  const image: JSONContent = { type: "image", attrs: { src: "/a.png" } };
  const create = (...content: JSONContent[]) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    editor = new Editor({
      element: host,
      extensions: [StarterKit, Image.configure({ inline: true }), Table, TableRow, TableHeader, TableCell],
      content: { type: "doc", content },
    });
    return editor;
  };
  const texts = (target: Editor) => readTiptapLines(target).map((line) => line.text);
  afterEach(() => {
    editor?.destroy();
    editor = null;
    document.body.innerHTML = "";
  });

  const atom = String.fromCharCode(0xfffc);

  it("分行结果与共享引擎解析存储内容完全一致", () => {
    const target = create(
      { type: "heading", attrs: { level: 2 }, content: [t("第一章 开端")] },
      paragraph(t("他"), t("不禁", "bold"), t("愣住。")),
      paragraph(),
      paragraph(t("上半"), br, t("下半"), image, t("尾")),
      paragraph(image),
      { type: "horizontalRule" },
      { type: "codeBlock", content: [t("a\nb")] },
      { type: "bulletList", content: [
        { type: "listItem", content: [paragraph(t("条目一"))] },
        { type: "listItem", content: [paragraph(t("条目二")), paragraph(t("条目二续"))] },
      ] },
      { type: "blockquote", content: [paragraph(t("引文"))] },
      { type: "table", content: [{ type: "tableRow", content: [
        { type: "tableHeader", content: [paragraph(t("表头"))] },
        { type: "tableCell", content: [paragraph(t("单元格"))] },
      ] }] },
    );
    const live = readTiptapLines(target);
    expect(live).toEqual(parseRichTextLines(target.getJSON()));
    expect(live.map((line) => line.text)).toEqual([
      "第一章 开端", "他不禁愣住。", "", "上半", `下半${atom}尾`, atom, "", "a", "b",
      "条目一", "条目二", "条目二续", "引文", "表头", "单元格",
    ]);
  });

  it("行内替换保留未改动文字的样式，一步撤销", () => {
    const target = create(paragraph(t("他"), t("不禁", "italic"), t("握紧"), t("长剑", "bold"), t("。")), paragraph(t("她缓缓转身。")));
    const before = target.getJSON();
    expect(applyTiptapLineEdits(target, [text(1, 2, "不禁", ""), text(2, 2, "缓缓", "")])).toBe(true);
    expect(texts(target)).toEqual(["他握紧长剑。", "她转身。"]);
    expect(target.getJSON().content?.[0].content).toContainEqual(t("长剑", "bold"));
    expect(target.commands.undo()).toBe(true);
    expect(target.getJSON()).toEqual(before);
  });

  it("整行改写只动变化的中段，多出来的段落插在后面，删掉的段落整块移除", () => {
    const target = create(
      paragraph(t("他"), t("缓缓", "italic"), t("拔出"), t("长剑", "bold"), t("。")),
      paragraph(t("要删掉的一段。")),
      paragraph(t("末段。")),
    );
    const before = target.getJSON();
    expect(applyTiptapLineEdits(target, [
      lines(1, ["他缓缓拔出长剑。"], ["他拔出长剑。", "剑很冷。"]),
      lines(2, ["要删掉的一段。"], []),
    ])).toBe(true);
    expect(texts(target)).toEqual(["他拔出长剑。", "剑很冷。", "末段。"]);
    expect(target.getJSON().content?.[0].content).toContainEqual(t("长剑", "bold"));
    expect(target.commands.undo()).toBe(true);
    expect(target.getJSON()).toEqual(before);
  });

  it("删除列表项时不留下空条目，删光正文后仍是合法文档", () => {
    const item = (value: string): JSONContent => ({ type: "listItem", content: [paragraph(t(value))] });
    const target = create({ type: "bulletList", content: [item("一"), item("二"), item("三")] }, paragraph(t("尾")));
    expect(applyTiptapLineEdits(target, [lines(2, ["二"], [])])).toBe(true);
    expect(target.getJSON().content?.[0].content).toHaveLength(2);
    expect(applyTiptapLineEdits(target, [lines(1, ["一", "三"], [])])).toBe(true);
    expect(texts(target)).toEqual(["尾"]);
    expect(applyTiptapLineEdits(target, [lines(1, ["尾"], [])])).toBe(true);
    expect(texts(target)).toEqual([""]);
    expect(applyTiptapLineEdits(target, [lines(1, [""], ["重新开始", "第二段"])])).toBe(true);
    expect(texts(target)).toEqual(["重新开始", "第二段"]);
  });

  it("硬换行隔开的行按原有换行方式增删", () => {
    const target = create(paragraph(t("甲"), br, t("乙"), br, t("丙")));
    expect(applyTiptapLineEdits(target, [lines(2, ["乙"], [])])).toBe(true);
    expect(texts(target)).toEqual(["甲", "丙"]);
    expect(applyTiptapLineEdits(target, [lines(2, [], ["新", ""])])).toBe(true);
    expect(texts(target)).toEqual(["甲", "新", "", "丙"]);
    expect(applyTiptapLineEdits(target, [lines(1, ["甲"], [])])).toBe(true);
    expect(texts(target)).toEqual(["新", "", "丙"]);
    expect(target.getJSON().content).toHaveLength(1);
  });

  it("插在最前面，以及紧跟标题、分割线和表格之后", () => {
    const target = create(
      { type: "heading", attrs: { level: 1 }, content: [t("第一章")] },
      { type: "horizontalRule" },
      { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", content: [paragraph(t("格"))] }] }] },
    );
    expect(applyTiptapLineEdits(target, [lines(1, [], ["题记"]), lines(2, [], ["开篇"]), lines(3, [], ["转场"])])).toBe(true);
    expect(texts(target).slice(0, 5)).toEqual(["题记", "第一章", "开篇", "", "转场"]);
    expect(target.getJSON().content?.slice(0, 6).map((node) => node.type)).toEqual([
      "paragraph", "heading", "paragraph", "horizontalRule", "paragraph", "table",
    ]);
  });

  it("含图片的行不能因改写丢图；改动没碰到图片时照常写入", () => {
    const target = create(paragraph(t("他缓缓看向"), image, t("，沉默。")));
    const before = target.getJSON();
    const line = `他缓缓看向${atom}，沉默。`;
    expect(applyTiptapLineEdits(target, [lines(1, [line], ["他看向，沉默。"])])).toBe(false);
    expect(target.getJSON()).toEqual(before);
    expect(applyTiptapLineEdits(target, [lines(1, [line], [`他看向${atom}，沉默。`])])).toBe(true);
    expect(JSON.stringify(target.getJSON())).toContain("/a.png");
  });

  it("正文对不上或只读时整体不写", () => {
    const target = create(paragraph(t("他不禁愣住。")), paragraph(t("她转身。")));
    const before = target.getJSON();
    expect(applyTiptapLineEdits(target, [text(1, 2, "不禁", ""), text(2, 1, "他", "")])).toBe(false);
    target.setEditable(false);
    expect(applyTiptapLineEdits(target, [text(1, 2, "不禁", "")])).toBe(false);
    expect(target.getJSON()).toEqual(before);
  });

  it("定位选中命中片段并让段落闪烁；只读时用浏览器选区高亮", () => {
    const target = create(paragraph(t("甲")), paragraph(t("他"), t("不禁", "bold"), t("愣住。")));
    expect(revealTiptapLines(target, { startLine: 2, column: 2, length: 2 })).toBe(true);
    const { from, to } = target.state.selection;
    expect(target.state.doc.textBetween(from, to)).toBe("不禁");
    expect(target.view.dom.querySelectorAll("p")[1].classList.contains("block-link-highlight")).toBe(true);
    target.setEditable(false);
    window.getSelection()?.removeAllRanges();
    expect(revealTiptapLines(target, { startLine: 2, column: 2, length: 2 })).toBe(true);
    expect(window.getSelection()?.toString()).toBe("不禁");
    expect(revealTiptapLines(target, { startLine: 9 })).toBe(false);
  });

  it("挂载与每次正文变化都按当前笔记广播，选区移动不广播", () => {
    const target = create(paragraph(t("甲乙")));
    const heard: string[] = [];
    const unsubscribe = subscribeEditorContentChanged((noteId) => heard.push(noteId));
    let noteId = "note-1";
    const stop = watchTiptapContent(target, () => noteId);
    expect(heard).toEqual(["note-1"]);
    target.commands.setTextSelection(2);
    expect(heard).toHaveLength(1);
    noteId = "note-2";
    target.commands.setContent("<p>外部更新</p>", { emitUpdate: false });
    expect(heard[heard.length - 1]).toBe("note-2");
    stop();
    const count = heard.length;
    target.commands.insertContent("x");
    expect(heard).toHaveLength(count);
    unsubscribe();
  });
});
