import { Schema, type DOMOutputSpec } from "@tiptap/pm/model";
import { EditorState, NodeSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  moveImageNode,
  resolveImageDropPosition,
  startMobileImageTouchDrag,
} from "@/lib/mobileImageTouchDrag";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      content: "inline*",
      group: "block",
      toDOM: (): DOMOutputSpec => ["p", 0],
    },
    bulletList: {
      content: "listItem+",
      group: "block",
      toDOM: (): DOMOutputSpec => ["ul", 0],
    },
    listItem: {
      content: "paragraph+",
      toDOM: (): DOMOutputSpec => ["li", 0],
    },
    image: {
      inline: true,
      group: "inline",
      atom: true,
      draggable: true,
      attrs: {
        src: {},
        width: { default: null },
        rotation: { default: 0 },
        flipX: { default: false },
        border: { default: null },
      },
      toDOM: (node): DOMOutputSpec => ["img", { src: node.attrs.src }],
    },
    text: { group: "inline" },
  },
});

const views: EditorView[] = [];
afterEach(() => {
  vi.useRealTimers();
  while (views.length) views.pop()?.destroy();
  document.querySelectorAll("[data-mobile-image-drag-ghost], [data-mobile-image-drop-indicator]").forEach((el) => el.remove());
});

function createEditorFixture() {
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, [
      schema.nodes.image.create({ src: "/a-039.png", width: 180, rotation: 90, flipX: true, border: "none" }),
    ]),
    schema.node("bulletList", null, [
      schema.node("listItem", null, [schema.node("paragraph", null, schema.text("明白了"))]),
      schema.node("listItem", null, [
        schema.node("paragraph", null, [
          schema.text("啊明白"),
          schema.nodes.image.create({ src: "/cabinet.png", width: 220, rotation: 0, flipX: false, border: "show" }),
        ]),
      ]),
    ]),
  ]);

  let firstImagePos = -1;
  let cabinetImagePos = -1;
  doc.descendants((node, pos) => {
    if (node.type.name === "image") {
      if (node.attrs.src === "/a-039.png") firstImagePos = pos;
      if (node.attrs.src === "/cabinet.png") cabinetImagePos = pos;
    }
  });

  const mount = document.createElement("div");
  document.body.appendChild(mount);
  const view = new EditorView(mount, {
    state: EditorState.create({ doc }),
  });
  views.push(view);
  return { view, mount, firstImagePos, cabinetImagePos };
}

describe("mobile image touch drag", () => {
  it("moves an image from a list item up beside an earlier image while preserving list text and image attrs", () => {
    const { view, firstImagePos, cabinetImagePos } = createEditorFixture();
    const targetAfterFirstImage = firstImagePos + 1;

    expect(moveImageNode(view, cabinetImagePos, targetAfterFirstImage)).toBe(true);

    const firstParagraph = view.state.doc.child(0);
    const firstParagraphImages: Array<{ src: string; width: number | null; border: string | null }> = [];
    firstParagraph.forEach((child) => {
      if (child.type.name === "image") {
        firstParagraphImages.push({
          src: child.attrs.src,
          width: child.attrs.width,
          border: child.attrs.border,
        });
      }
    });
    expect(firstParagraphImages).toEqual([
      { src: "/a-039.png", width: 180, border: "none" },
      { src: "/cabinet.png", width: 220, border: "show" },
    ]);

    const secondListItem = view.state.doc.child(1).child(1);
    expect(secondListItem.textContent).toBe("啊明白");
    expect(secondListItem.child(0).childCount).toBe(1);
    expect(view.state.selection instanceof NodeSelection).toBe(true);
    expect((view.state.selection as NodeSelection).node.attrs.src).toBe("/cabinet.png");
  });

  it("moves an earlier image downward beside a later image with mapped coordinates", () => {
    const { view, firstImagePos, cabinetImagePos } = createEditorFixture();
    const targetAfterCabinet = cabinetImagePos + 1;

    expect(moveImageNode(view, firstImagePos, targetAfterCabinet)).toBe(true);

    expect(view.state.doc.child(0).childCount).toBe(0);
    const secondListParagraph = view.state.doc.child(1).child(1).child(0);
    const nodes: string[] = [];
    secondListParagraph.forEach((child) => {
      nodes.push(child.type.name === "image" ? child.attrs.src : child.text || "");
    });
    expect(nodes).toEqual(["啊明白", "/cabinet.png", "/a-039.png"]);
    expect(secondListParagraph.child(2).attrs.rotation).toBe(90);
    expect(secondListParagraph.child(2).attrs.flipX).toBe(true);
  });

  it("returns false without modifying the doc when dropped back onto the original image position", () => {
    const { view, cabinetImagePos } = createEditorFixture();
    const before = view.state.doc;

    expect(moveImageNode(view, cabinetImagePos, cabinetImagePos)).toBe(false);
    expect(moveImageNode(view, cabinetImagePos, cabinetImagePos + 1)).toBe(false);
    expect(view.state.doc.eq(before)).toBe(true);
  });

  it("cancels long-press drag when user scrolls before threshold and moves image after long-press release", () => {
    vi.useFakeTimers();
    const { view, firstImagePos, cabinetImagePos } = createEditorFixture();
    const targetPos = firstImagePos + 1;

    vi.spyOn(view, "posAtCoords").mockReturnValue({ pos: targetPos, inside: 0 });
    vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 120, right: 120, top: 40, bottom: 80 });

    const wrapperEl = document.createElement("span");
    const imgEl = document.createElement("img");
    imgEl.src = "/cabinet.png";
    wrapperEl.appendChild(imgEl);

    const activeStates: boolean[] = [];

    // 1. Scroll gesture before 280ms should cancel cleanly without activating drag.
    const scrollSession = startMobileImageTouchDrag({
      view,
      getPos: () => cabinetImagePos,
      wrapperEl,
      imgEl,
      startX: 100,
      startY: 200,
      onActiveChange: (value) => activeStates.push(value),
    });
    const moveEvent = new Event("touchmove", { cancelable: true }) as unknown as TouchEvent;
    Object.defineProperty(moveEvent, "touches", { value: [{ clientX: 100, clientY: 230 }] });
    window.dispatchEvent(moveEvent);
    vi.advanceTimersByTime(350);
    expect(activeStates).toEqual([]);
    expect(document.querySelector("[data-mobile-image-drag-ghost]")).toBeNull();
    scrollSession.cancel();

    // 2. Stationary long press activates drag, shows ghost + indicator, and moves node on touchend.
    const dragSession = startMobileImageTouchDrag({
      view,
      getPos: () => cabinetImagePos,
      wrapperEl,
      imgEl,
      startX: 100,
      startY: 200,
      onActiveChange: (value) => activeStates.push(value),
    });
    vi.advanceTimersByTime(300);
    expect(activeStates).toEqual([true]);
    expect(document.querySelector("[data-mobile-image-drag-ghost]")).not.toBeNull();
    expect(document.querySelector("[data-mobile-image-drop-indicator]")).not.toBeNull();

    const dragMove = new Event("touchmove", { cancelable: true }) as unknown as TouchEvent;
    Object.defineProperty(dragMove, "touches", { value: [{ clientX: 150, clientY: 60 }] });
    window.dispatchEvent(dragMove);

    const resolved = resolveImageDropPosition(view, cabinetImagePos, 150, 60);
    expect(resolved).toEqual({ pos: targetPos, isNoOp: false });

    const dragEnd = new Event("touchend", { cancelable: true }) as unknown as TouchEvent;
    Object.defineProperty(dragEnd, "changedTouches", { value: [{ clientX: 150, clientY: 60 }] });
    window.dispatchEvent(dragEnd);

    expect(activeStates).toEqual([true, false]);
    expect(document.querySelector("[data-mobile-image-drag-ghost]")).toBeNull();
    expect(document.querySelector("[data-mobile-image-drop-indicator]")).toBeNull();
    expect(view.state.doc.child(0).childCount).toBe(2);
    expect(view.state.doc.child(0).child(1).attrs.src).toBe("/cabinet.png");
    dragSession.cancel();
  });
});
