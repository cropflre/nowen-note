import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const noteListSource = readFileSync(
  path.resolve(__dirname, "../NoteList.tsx"),
  "utf8",
);

describe("NoteList Android touch interaction", () => {
  it("粗指针设备上的笔记卡片不启用 HTML draggable", () => {
    expect(noteListSource).toContain(
      "shouldUseHtmlNoteDragging(canDragSort, isCoarsePointer())",
    );
    const cards = noteListSource.split(/<NoteCard\b/).slice(1);
    expect(cards.length).toBeGreaterThanOrEqual(4);
    for (const card of cards) {
      expect(card.split("/>", 1)[0]).toContain("draggable={useHtmlNoteDragging}");
    }
  });

  it("移动端触摸排序必须先进入排序模式，且仅通过固定拖动手柄触发", () => {
    expect(noteListSource).toContain("shouldUseTouchDragHandle(canDragSort, touchReorderMode)");
    expect(noteListSource).toContain("data-note-touch-drag-handle=");
    expect(noteListSource).toContain("data-note-list-reorder-banner=");
    expect(noteListSource).toContain("onDragHandleTouchStart");
    expect(noteListSource).toContain("onDragHandleTouchCancel");
    expect(noteListSource).not.toContain("deltaY > 10 && deltaY > deltaX");
  });
});
