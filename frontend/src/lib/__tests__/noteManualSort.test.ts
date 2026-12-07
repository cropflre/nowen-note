import { describe, expect, it } from "vitest";
import {
  canNotesBeReorderedTogether,
  findTouchDropTarget,
  getDropZoneFromClientY,
  getNoteListDragHint,
  reorderNotesWithinNotebook,
  shouldShowTouchReorderAction,
  shouldUseHtmlNoteDragging,
  shouldUseTouchDragHandle,
} from "@/lib/noteManualSort";

const note = (id: string, notebookId = "nb", isLocked = 0) => ({
  id,
  notebookId,
  isLocked,
});

describe("reorderNotesWithinNotebook", () => {
  it("在同一笔记本内把笔记移到目标笔记之前", () => {
    const result = reorderNotesWithinNotebook(
      [note("a"), note("b"), note("c")],
      "c",
      "a",
      "before",
    );

    expect(result?.notes.map((n) => n.id)).toEqual(["c", "a", "b"]);
    expect(result?.items).toEqual([
      { id: "c", sortOrder: 0 },
      { id: "a", sortOrder: 1 },
      { id: "b", sortOrder: 2 },
    ]);
  });

  it("在同一笔记本内把笔记移到目标笔记之后", () => {
    const result = reorderNotesWithinNotebook(
      [note("a"), note("b"), note("c")],
      "a",
      "c",
      "after",
    );

    expect(result?.notes.map((n) => n.id)).toEqual(["b", "c", "a"]);
  });

  it("不同笔记本或锁定笔记不排序", () => {
    expect(reorderNotesWithinNotebook([note("a"), note("b", "other")], "a", "b", "before")).toBeNull();
    expect(reorderNotesWithinNotebook([note("a", "nb", 1), note("b")], "a", "b", "before")).toBeNull();
  });

  it("混合列表中只持久化同一笔记本的 sortOrder", () => {
    const result = reorderNotesWithinNotebook(
      [note("a"), note("x", "other"), note("b"), note("c")],
      "c",
      "a",
      "before",
    );

    expect(result?.notes.map((n) => n.id)).toEqual(["c", "a", "x", "b"]);
    expect(result?.items).toEqual([
      { id: "c", sortOrder: 0 },
      { id: "a", sortOrder: 1 },
      { id: "b", sortOrder: 2 },
    ]);
  });

  it("置顶分组存在时只持久化当前分组的手动顺序", () => {
    const result = reorderNotesWithinNotebook(
      [
        { ...note("pinned"), isPinned: 1, sortOrder: 9 },
        { ...note("a"), isPinned: 0, sortOrder: 0 },
        { ...note("b"), isPinned: 0, sortOrder: 1 },
        { ...note("c"), isPinned: 0, sortOrder: 2 },
      ],
      "c",
      "a",
      "before",
    );

    expect(result?.notes.map((n) => n.id)).toEqual(["pinned", "c", "a", "b"]);
    expect(result?.notes.map((n) => n.sortOrder)).toEqual([9, 0, 1, 2]);
    expect(result?.items).toEqual([
      { id: "c", sortOrder: 0 },
      { id: "a", sortOrder: 1 },
      { id: "b", sortOrder: 2 },
    ]);
  });

  it("不允许把笔记拖到另一个置顶分组", () => {
    expect(reorderNotesWithinNotebook(
      [{ ...note("pinned"), isPinned: 1 }, { ...note("normal"), isPinned: 0 }],
      "pinned",
      "normal",
      "before",
    )).toBeNull();
  });
});

describe("getNoteListDragHint", () => {
  it("非手动排序时提示切换到手动排序", () => {
    expect(getNoteListDragHint(false)).toBe("切换到手动排序后可拖动调整顺序");
  });

  it("手动排序时提示可拖动", () => {
    expect(getNoteListDragHint(true)).toBe("拖动调整笔记顺序");
  });
});

describe("shouldUseHtmlNoteDragging", () => {
  it("在粗指针触摸设备上禁用 HTML 拖拽", () => {
    expect(shouldUseHtmlNoteDragging(true, true)).toBe(false);
    expect(shouldUseHtmlNoteDragging(true, false)).toBe(true);
    expect(shouldUseHtmlNoteDragging(false, false)).toBe(false);
  });
});

describe("mobile touch reorder gating", () => {
  it("仅在支持手动排序的视图和移动端/粗指针设备上展示调整排序入口", () => {
    expect(shouldShowTouchReorderAction(true, true)).toBe(true);
    expect(shouldShowTouchReorderAction(true, false)).toBe(false);
    expect(shouldShowTouchReorderAction(false, true)).toBe(false);
  });

  it("仅在手动排序且主动进入排序模式时显示触摸拖动手柄", () => {
    expect(shouldUseTouchDragHandle(true, false)).toBe(false);
    expect(shouldUseTouchDragHandle(false, true)).toBe(false);
    expect(shouldUseTouchDragHandle(true, true)).toBe(true);
  });

  it("校验两条笔记是否允许在同一分组内手动重排", () => {
    expect(canNotesBeReorderedTogether(note("a"), note("b"))).toBe(true);
    expect(canNotesBeReorderedTogether(note("a"), note("a"))).toBe(false);
    expect(canNotesBeReorderedTogether(note("a"), note("b", "other"))).toBe(false);
    expect(canNotesBeReorderedTogether(note("a", "nb", 1), note("b"))).toBe(false);
    expect(canNotesBeReorderedTogether({ ...note("a"), isPinned: 1 }, { ...note("b"), isPinned: 0 })).toBe(false);
  });

  it("根据指针纵坐标判断落到卡片上半区或下半区，支持拖到最后一条之后", () => {
    const rect = { top: 100, height: 80 };
    expect(getDropZoneFromClientY(120, rect)).toBe("before");
    expect(getDropZoneFromClientY(139, rect)).toBe("before");
    expect(getDropZoneFromClientY(140, rect)).toBe("after");
    expect(getDropZoneFromClientY(175, rect)).toBe("after");
  });

  it("按触摸纵坐标计算目标卡片及上下插入位置", () => {
    const rects: [string, Pick<DOMRect, "top" | "bottom" | "height">][] = [
      ["a", { top: 0, bottom: 80, height: 80 }],
      ["b", { top: 84, bottom: 164, height: 80 }],
      ["c", { top: 168, bottom: 248, height: 80 }],
    ];
    expect(findTouchDropTarget(20, "a", rects)).toBeNull();
    expect(findTouchDropTarget(100, "a", rects)).toEqual({ noteId: "b", zone: "before" });
    expect(findTouchDropTarget(150, "a", rects)).toEqual({ noteId: "b", zone: "after" });
    expect(findTouchDropTarget(230, "a", rects)).toEqual({ noteId: "c", zone: "after" });
    expect(findTouchDropTarget(300, "a", rects)).toBeNull();
  });
});
