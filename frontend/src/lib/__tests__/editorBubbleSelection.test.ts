import { describe, expect, it } from "vitest";
import {
  resolveEditorBubbleKind,
  resolveEditorBubblePosition,
  resolveVerticalSelectionMenuPosition,
} from "../editorBubbleSelection";

describe("resolveEditorBubbleKind", () => {
  it("keeps text selected inside a table text-only", () => {
    expect(resolveEditorBubbleKind({ selectionKind: "text", tableActive: true, linkActive: false, hasVisibleText: true })).toBe("text");
  });

  it("shows only the table bubble for a cell selection", () => {
    expect(resolveEditorBubbleKind({ selectionKind: "cell", tableActive: true, linkActive: false, hasVisibleText: true })).toBe("table");
  });

  it("gives an image node selection priority inside a table", () => {
    expect(resolveEditorBubbleKind({ selectionKind: "image", tableActive: true, linkActive: false, hasVisibleText: false })).toBe("image");
  });

  it("gives an empty table caret priority over a link bubble", () => {
    expect(resolveEditorBubbleKind({ selectionKind: "empty", tableActive: true, linkActive: true, hasVisibleText: false })).toBe("table");
  });

  it("shows a caret link bubble outside tables", () => {
    expect(resolveEditorBubbleKind({ selectionKind: "empty", tableActive: false, linkActive: true, hasVisibleText: false })).toBe("link");
  });

  it("hides text actions for invisible-only selections", () => {
    expect(resolveEditorBubbleKind({ selectionKind: "text", tableActive: true, linkActive: false, hasVisibleText: false })).toBe("none");
  });
});

describe("resolveEditorBubblePosition", () => {
  it("keeps an Android touch bubble below the selection", () => {
    expect(resolveEditorBubblePosition({
      anchorTop: 300,
      anchorBottom: 360,
      centerX: 180,
      bubbleWidth: 220,
      bubbleHeight: 40,
      viewportTop: 0,
      viewportLeft: 0,
      viewportWidth: 360,
      viewportHeight: 640,
      touchLayout: true,
    })).toEqual({ top: 368, left: 70 });
  });

  it("docks a touch bubble at the visible bottom instead of moving it above the selection", () => {
    expect(resolveEditorBubblePosition({
      anchorTop: 500,
      anchorBottom: 620,
      centerX: 180,
      bubbleWidth: 600,
      bubbleHeight: 40,
      viewportTop: 0,
      viewportLeft: 0,
      viewportWidth: 360,
      viewportHeight: 640,
      touchLayout: true,
    })).toEqual({ top: 592, left: 8 });
  });

  it("keeps the desktop bubble above the selection", () => {
    expect(resolveEditorBubblePosition({
      anchorTop: 300,
      anchorBottom: 360,
      centerX: 180,
      bubbleWidth: 220,
      bubbleHeight: 40,
      viewportTop: 0,
      viewportLeft: 0,
      viewportWidth: 360,
      viewportHeight: 640,
      touchLayout: false,
    })).toEqual({ top: 256, left: 70 });
  });
});

describe("resolveVerticalSelectionMenuPosition", () => {
  const viewport = { viewportTop: 0, viewportLeft: 0, viewportWidth: 1280, viewportHeight: 800 };

  it("places the vertical menu below the selection aligned to anchorLeft without overlapping text", () => {
    const pos = resolveVerticalSelectionMenuPosition({
      anchorTop: 180,
      anchorBottom: 204,
      anchorLeft: 320,
      anchorRight: 680,
      menuWidth: 208,
      menuHeight: 360,
      ...viewport,
    });
    expect(pos.top).toBe(212);
    expect(pos.left).toBe(320);
    expect(pos.maxHeight).toBe(360);
    // 绝不遮挡选区文字
    expect(pos.top).toBeGreaterThanOrEqual(204 + 8);
  });

  it("flips above the selection when space below is insufficient", () => {
    const pos = resolveVerticalSelectionMenuPosition({
      anchorTop: 620,
      anchorBottom: 644,
      anchorLeft: 320,
      anchorRight: 680,
      menuWidth: 208,
      menuHeight: 340,
      ...viewport,
    });
    expect(pos.top).toBe(620 - 340 - 8);
    expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(620 - 8);
    expect(pos.left).toBe(320);
  });

  it("moves to the right of a tall multi-line selection when neither below nor above fits", () => {
    const pos = resolveVerticalSelectionMenuPosition({
      anchorTop: 180,
      anchorBottom: 620,
      anchorLeft: 260,
      anchorRight: 720,
      menuWidth: 208,
      menuHeight: 360,
      ...viewport,
    });
    expect(pos.left).toBe(728);
    expect(pos.top).toBe(180);
    expect(pos.maxHeight).toBe(360);
  });

  it("moves to the left of a tall selection near the right edge", () => {
    const pos = resolveVerticalSelectionMenuPosition({
      anchorTop: 180,
      anchorBottom: 620,
      anchorLeft: 560,
      anchorRight: 1180,
      menuWidth: 208,
      menuHeight: 360,
      ...viewport,
    });
    expect(pos.left).toBe(560 - 208 - 8);
    expect(pos.top).toBe(180);
  });

  it("shrinks maxHeight on the roomier vertical side instead of overlapping when side space is unavailable", () => {
    const pos = resolveVerticalSelectionMenuPosition({
      anchorTop: 180,
      anchorBottom: 260,
      anchorLeft: 40,
      anchorRight: 460,
      menuWidth: 208,
      menuHeight: 360,
      viewportTop: 0,
      viewportLeft: 0,
      viewportWidth: 500,
      viewportHeight: 540,
    });
    // 下方可用空间 540 - 8 - (260 + 8) = 264 >= 160，贴下方并收紧 maxHeight，零遮挡
    expect(pos.top).toBe(268);
    expect(pos.maxHeight).toBe(264);
    expect(pos.left).toBe(40);
  });

  it("上下都只差一点时收紧高度贴着选区，不移到两侧", () => {
    // 屏幕中部跨两行的选区：上下各剩 357，菜单要 380
    const pos = resolveVerticalSelectionMenuPosition({
      anchorTop: 373,
      anchorBottom: 427,
      anchorLeft: 560,
      anchorRight: 1040,
      menuWidth: 208,
      menuHeight: 380,
      ...viewport,
    });
    expect(pos).toEqual({ top: 435, left: 560, maxHeight: 357 });
  });

  it("上下放时对齐首尾光标，左右放时避开整个选区", () => {
    // 从第一行中间选到最后一行中间：光标在 700，但中间各行从 560 占到 1000
    const selection = { anchorLeft: 560, anchorRight: 1000, alignLeft: 700, menuWidth: 208, menuHeight: 360, ...viewport };
    expect(resolveVerticalSelectionMenuPosition({ ...selection, anchorTop: 180, anchorBottom: 230 }).left).toBe(700);
    expect(resolveVerticalSelectionMenuPosition({ ...selection, anchorTop: 100, anchorBottom: 700 }).left).toBe(1008);
    expect(resolveVerticalSelectionMenuPosition({ ...selection, anchorRight: 1200, anchorTop: 100, anchorBottom: 700 }).left).toBe(560 - 208 - 8);
  });

  it("clamps left inside the viewport when the selection starts near the right edge", () => {
    const pos = resolveVerticalSelectionMenuPosition({
      anchorTop: 180,
      anchorBottom: 204,
      anchorLeft: 1180,
      anchorRight: 1240,
      menuWidth: 208,
      menuHeight: 320,
      ...viewport,
    });
    expect(pos.top).toBe(212);
    expect(pos.left).toBe(1280 - 208 - 8);
  });
});
