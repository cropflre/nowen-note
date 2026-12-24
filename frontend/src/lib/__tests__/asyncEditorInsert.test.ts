import { Schema, type DOMOutputSpec } from "@tiptap/pm/model";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { afterEach, describe, expect, it } from "vitest";
import {
  advanceAsyncInsertAnchor,
  captureAsyncInsertAnchor,
  mapAsyncInsertAnchors,
  releaseAsyncInsertAnchor,
  restoreAsyncInsertAnchor,
  type AsyncInsertAnchor,
} from "@/lib/asyncEditorInsert";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      content: "inline*",
      group: "block",
      toDOM: (): DOMOutputSpec => ["p", 0],
    },
    horizontalRule: {
      group: "block",
      atom: true,
      toDOM: (): DOMOutputSpec => ["hr"],
    },
    image: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: { src: {} },
      toDOM: (node): DOMOutputSpec => ["img", { src: node.attrs.src }],
    },
    text: { group: "inline" },
  },
});

const views: EditorView[] = [];
afterEach(() => {
  while (views.length) views.pop()?.destroy();
});

function createDividerView(selection: "after" | "divider" = "after") {
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, schema.text("111")),
    schema.node("horizontalRule"),
    schema.node("paragraph"),
  ]);
  const horizontalRulePos = doc.child(0).nodeSize;
  const afterDividerPos = horizontalRulePos + doc.child(1).nodeSize + 1;
  const state = EditorState.create({
    doc,
    selection: selection === "divider"
      ? NodeSelection.create(doc, horizontalRulePos)
      : TextSelection.create(doc, afterDividerPos),
  });
  const view = new EditorView(document.createElement("div"), { state });
  views.push(view);
  return { view, horizontalRulePos, afterDividerPos };
}

describe("async editor insertion anchors", () => {
  it("restores insertion below a horizontal rule after selection drift", () => {
    const { view } = createDividerView("after");
    const anchor = captureAsyncInsertAnchor(view);

    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));
    expect(restoreAsyncInsertAnchor(view, anchor)).toBe(true);
    const image = schema.nodes.image.create({ src: "/test.png" });
    view.dispatch(view.state.tr.replaceSelectionWith(image));

    expect(view.state.doc.child(1).type.name).toBe("horizontalRule");
    expect(view.state.doc.child(2).type.name).toBe("paragraph");
    expect(view.state.doc.child(2).child(0).type.name).toBe("image");
  });

  it("biases a selected horizontal rule toward the following paragraph", () => {
    const { view, horizontalRulePos } = createDividerView("divider");
    const anchor = captureAsyncInsertAnchor(view);

    expect(anchor.from).toBe(horizontalRulePos + 1);
    expect(restoreAsyncInsertAnchor(view, anchor)).toBe(true);
    expect(view.state.selection.$from.parent.type.name).toBe("paragraph");
    expect(view.state.selection.from).toBeGreaterThan(horizontalRulePos);
  });

  it("maps a pending anchor through edits and advances it after insertion", () => {
    const { view, afterDividerPos } = createDividerView("after");
    const anchors = new Set<AsyncInsertAnchor>();
    const anchor = captureAsyncInsertAnchor(view);
    anchors.add(anchor);

    const prefix = view.state.tr.insertText("abc", 1);
    mapAsyncInsertAnchors(anchors, prefix);
    view.dispatch(prefix);
    expect(anchor.from).toBe(afterDividerPos + 3);

    expect(restoreAsyncInsertAnchor(view, anchor)).toBe(true);
    const image = schema.nodes.image.create({ src: "/test.png" });
    const imageInsert = view.state.tr.replaceSelectionWith(image);
    mapAsyncInsertAnchors(anchors, imageInsert);
    view.dispatch(imageInsert);
    expect(anchor.from).toBeGreaterThan(afterDividerPos + 3);

    releaseAsyncInsertAnchor(anchors, anchor);
    expect(anchor.active).toBe(false);
    expect(anchors.size).toBe(0);
  });

  it("keeps multi-image insertion in exact order even when anchor snaps across a block boundary", () => {
    const { view } = createDividerView("divider");
    const anchors = new Set<AsyncInsertAnchor>();
    const anchor = captureAsyncInsertAnchor(view);
    anchors.add(anchor);

    const insertImage = (src: string) => {
      expect(restoreAsyncInsertAnchor(view, anchor)).toBe(true);
      const image = schema.nodes.image.create({ src });
      const tr = view.state.tr.replaceSelectionWith(image);
      mapAsyncInsertAnchors(anchors, tr);
      view.dispatch(tr);
      advanceAsyncInsertAnchor(view, anchor);
    };

    insertImage("/img-1.png");
    insertImage("/img-2.png");
    insertImage("/img-3.png");

    const targetParagraph = view.state.doc.child(2);
    const srcs: string[] = [];
    targetParagraph.forEach((child) => {
      if (child.type.name === "image") srcs.push(child.attrs.src);
    });
    expect(srcs).toEqual(["/img-1.png", "/img-2.png", "/img-3.png"]);
  });

  it("advances a non-collapsed anchor so subsequent images append instead of overwriting the first image", () => {
    const doc = schema.node("doc", null, [
      schema.node("paragraph", null, schema.text("hello world")),
    ]);
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 1, 6), // "hello"
    });
    const view = new EditorView(document.createElement("div"), { state });
    views.push(view);

    const anchors = new Set<AsyncInsertAnchor>();
    const anchor = captureAsyncInsertAnchor(view);
    anchors.add(anchor);

    for (const src of ["/a.png", "/b.png", "/c.png"]) {
      expect(restoreAsyncInsertAnchor(view, anchor)).toBe(true);
      const tr = view.state.tr.replaceSelectionWith(schema.nodes.image.create({ src }));
      mapAsyncInsertAnchors(anchors, tr);
      view.dispatch(tr);
      advanceAsyncInsertAnchor(view, anchor);
    }

    const paragraph = view.state.doc.child(0);
    const items: string[] = [];
    paragraph.forEach((child) => {
      items.push(child.type.name === "image" ? child.attrs.src : child.text || "");
    });
    expect(items).toEqual(["/a.png", "/b.png", "/c.png", " world"]);
  });

  it.each([
    ["earlier text changed", ["甲甲甲", "乙", "丙"], "甲甲甲|乙"],
    ["later text changed", ["甲", "乙", "丙丙", "丁"], "甲|乙"],
    ["text was added in front of it", ["甲", "新乙", "丙"], "甲|新乙"],
    ["text was added right behind it", ["甲", "乙新", "丙"], "甲|乙"],
    ["a paragraph was removed before it", ["乙", "丙"], "乙"],
    ["only its own paragraph is left", ["乙"], "乙"],
    ["nothing changed", ["甲", "乙", "丙"], "甲|乙"],
  ])("finds the place again when another device's version replaces the whole note: %s", (_name, texts, expected) => {
    const make = (paragraphs: string[]) => schema.node("doc", null, paragraphs.map((text) => schema.node("paragraph", null, schema.text(text))));
    const doc = make(["甲", "乙", "丙"]);
    const end = doc.child(0).nodeSize + doc.child(1).nodeSize - 1; // “乙”后面
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, end) });
    const waiting = captureAsyncInsertAnchor({ state });
    const held: AsyncInsertAnchor = { ...waiting, held: true };
    const replacement = state.tr.replaceWith(0, doc.content.size, make(texts).content);
    mapAsyncInsertAnchors([waiting, held], replacement);
    for (const anchor of [waiting, held]) {
      expect(anchor.from).toBe(anchor.to);
      expect(replacement.doc.textBetween(0, anchor.from, "|")).toBe(expected);
      expect(replacement.doc.resolve(anchor.from).parent.type.name).toBe("paragraph");
    }
  });

  it("keeps a held place in front of text typed at the same spot", () => {
    const doc = schema.node("doc", null, [schema.node("paragraph", null, schema.text("前后"))]);
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 2) });
    const waiting = captureAsyncInsertAnchor({ state });
    const held: AsyncInsertAnchor = { ...waiting, held: true };
    mapAsyncInsertAnchors([waiting, held], state.tr.insertText("中间", 2));
    expect([waiting.from, held.from, held.to]).toEqual([4, 2, 2]);
  });

  it("keeps consecutive multi-image batches strictly ordered at the cursor", () => {
    const doc = schema.node("doc", null, [
      schema.node("paragraph", null, schema.text("prefix")),
    ]);
    const endPos = doc.child(0).nodeSize - 1;
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, endPos),
    });
    const view = new EditorView(document.createElement("div"), { state });
    views.push(view);

    const anchors = new Set<AsyncInsertAnchor>();
    const batch1 = captureAsyncInsertAnchor(view);
    const batch2 = captureAsyncInsertAnchor(view);
    anchors.add(batch1);
    anchors.add(batch2);

    const append = (anchor: AsyncInsertAnchor, src: string) => {
      expect(restoreAsyncInsertAnchor(view, anchor)).toBe(true);
      const tr = view.state.tr.replaceSelectionWith(schema.nodes.image.create({ src }));
      mapAsyncInsertAnchors(anchors, tr);
      view.dispatch(tr);
      advanceAsyncInsertAnchor(view, anchor);
    };

    append(batch1, "/1.png");
    append(batch1, "/2.png");
    releaseAsyncInsertAnchor(anchors, batch1);

    append(batch2, "/3.png");
    append(batch2, "/4.png");
    releaseAsyncInsertAnchor(anchors, batch2);

    const srcs: string[] = [];
    view.state.doc.child(0).forEach((child) => {
      if (child.type.name === "image") srcs.push(child.attrs.src);
    });
    expect(srcs).toEqual(["/1.png", "/2.png", "/3.png", "/4.png"]);
  });
});
