import { describe, expect, it } from "vitest";
import {
  PINNED_COLLAPSE_THRESHOLD,
  classifyRecentTimeBucket,
  groupNotesByRecentTime,
  partitionCollapsiblePinnedNotes,
  sortNotesByRecentUpdatedAt,
} from "@/lib/noteListGrouping";

describe("noteListGrouping", () => {
  it("sorts notes strictly by updatedAt descending without letting pinned notes hijack the top", () => {
    const notes = [
      { id: "old-pinned", isPinned: 1, updatedAt: "2026-10-27T08:00:00Z" },
      { id: "fresh-normal", isPinned: 0, updatedAt: "2026-12-12T18:00:00Z" },
      { id: "mid-pinned", isPinned: 1, updatedAt: "2026-12-10T10:00:00Z" },
    ];

    expect(sortNotesByRecentUpdatedAt(notes).map((n) => n.id)).toEqual([
      "fresh-normal",
      "mid-pinned",
      "old-pinned",
    ]);
  });

  it("groups recently edited notes into Today / Yesterday / Last 7 Days / Last 30 Days / Earlier buckets", () => {
    const now = new Date(2026, 11, 12, 18, 0, 0); // 2026-12-12 18:00 local
    const mkLocal = (year: number, monthIndex: number, day: number, hour = 12) =>
      new Date(year, monthIndex, day, hour, 0, 0).toISOString();

    const items = [
      { id: "n-today", updatedAt: mkLocal(2026, 11, 12, 10) },
      { id: "n-yesterday", updatedAt: mkLocal(2026, 11, 11, 15) },
      { id: "n-week", updatedAt: mkLocal(2026, 11, 8, 9) },
      { id: "n-month", updatedAt: mkLocal(2026, 10, 25, 9) },
      { id: "n-old", updatedAt: mkLocal(2026, 9, 1, 9) },
    ];

    expect(classifyRecentTimeBucket(items[0].updatedAt, now)).toBe("today");
    expect(classifyRecentTimeBucket(items[1].updatedAt, now)).toBe("yesterday");
    expect(classifyRecentTimeBucket(items[2].updatedAt, now)).toBe("last7Days");
    expect(classifyRecentTimeBucket(items[3].updatedAt, now)).toBe("last30Days");
    expect(classifyRecentTimeBucket(items[4].updatedAt, now)).toBe("earlier");

    const grouped = groupNotesByRecentTime(items, now);
    expect(grouped.map((g) => [g.bucket, g.items.map((x) => x.id)])).toEqual([
      ["today", ["n-today"]],
      ["yesterday", ["n-yesterday"]],
      ["last7Days", ["n-week"]],
      ["last30Days", ["n-month"]],
      ["earlier", ["n-old"]],
    ]);
  });

  it("collapses pinned notes into a dedicated group only when pinnedFirst is enabled and count exceeds threshold", () => {
    const sixPinnedAndTwoNormal = [
      ...Array.from({ length: 6 }, (_, i) => ({ id: `p-${i}`, isPinned: 1 })),
      { id: "n-1", isPinned: 0 },
      { id: "n-2", isPinned: 0 },
    ];

    const collapsed = partitionCollapsiblePinnedNotes(sixPinnedAndTwoNormal, { enabled: true });
    expect(collapsed.shouldCollapseGroup).toBe(true);
    expect(collapsed.pinned).toHaveLength(6);
    expect(collapsed.rest.map((n) => n.id)).toEqual(["n-1", "n-2"]);

    const disabled = partitionCollapsiblePinnedNotes(sixPinnedAndTwoNormal, { enabled: false });
    expect(disabled.shouldCollapseGroup).toBe(false);
    expect(disabled.pinned).toHaveLength(0);
    expect(disabled.rest).toHaveLength(8);

    const threePinned = [
      ...Array.from({ length: PINNED_COLLAPSE_THRESHOLD }, (_, i) => ({ id: `p-${i}`, isPinned: 1 })),
      { id: "n-1", isPinned: 0 },
    ];
    const notCollapsed = partitionCollapsiblePinnedNotes(threePinned, { enabled: true });
    expect(notCollapsed.shouldCollapseGroup).toBe(false);
  });
});
