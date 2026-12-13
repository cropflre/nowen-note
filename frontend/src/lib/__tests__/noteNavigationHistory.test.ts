import { beforeEach, describe, expect, it } from "vitest";
import {
  getNoteHistorySnapshot,
  pruneNoteFromHistory,
  recordNoteVisit,
  resetNoteHistory,
  revertPendingNoteHistory,
  stepNoteHistory,
  updateCurrentNoteHistoryScroll,
  updateNoteHistoryTitle,
} from "@/lib/noteNavigationHistory";

describe("noteNavigationHistory", () => {
  beforeEach(() => {
    resetNoteHistory();
  });

  it("tracks visits, supports back/forward stepping, and truncates forward stack on new navigation", () => {
    recordNoteVisit({ noteId: "note-a", title: "A" });
    updateCurrentNoteHistoryScroll("note-a", 420);
    recordNoteVisit({ noteId: "note-b", title: "B" });
    recordNoteVisit({ noteId: "note-c", title: "C" });

    expect(getNoteHistorySnapshot().canGoBack).toBe(true);
    expect(getNoteHistorySnapshot().canGoForward).toBe(false);
    expect(getNoteHistorySnapshot().backEntry?.noteId).toBe("note-b");

    const backToB = stepNoteHistory("back");
    expect(backToB?.noteId).toBe("note-b");
    recordNoteVisit({ noteId: "note-b", title: "B" });
    expect(getNoteHistorySnapshot().canGoBack).toBe(true);
    expect(getNoteHistorySnapshot().canGoForward).toBe(true);
    expect(getNoteHistorySnapshot().forwardEntry?.noteId).toBe("note-c");

    const backToA = stepNoteHistory("back");
    expect(backToA?.noteId).toBe("note-a");
    expect(backToA?.scrollTop).toBe(420);
    recordNoteVisit({ noteId: "note-a", title: "A" });
    expect(getNoteHistorySnapshot().canGoBack).toBe(false);

    // Navigating to a new note from the middle drops forward stack (B, C)
    recordNoteVisit({ noteId: "note-d", title: "D" });
    expect(getNoteHistorySnapshot().canGoForward).toBe(false);
    expect(getNoteHistorySnapshot().backEntry?.noteId).toBe("note-a");
  });

  it("deduplicates consecutive visits and updates titles across history", () => {
    recordNoteVisit({ noteId: "note-a", title: "Old A" });
    recordNoteVisit({ noteId: "note-a", title: "Old A" });
    recordNoteVisit({ noteId: "note-b", title: "B" });
    updateNoteHistoryTitle("note-a", "New A");

    const snap = getNoteHistorySnapshot();
    expect(snap.entries).toHaveLength(2);
    expect(snap.backEntry?.title).toBe("New A");
  });

  it("prunes deleted notes and collapses adjacent duplicates", () => {
    recordNoteVisit({ noteId: "note-a", title: "A" });
    recordNoteVisit({ noteId: "note-b", title: "B" });
    recordNoteVisit({ noteId: "note-a", title: "A" });
    pruneNoteFromHistory("note-b");

    const snap = getNoteHistorySnapshot();
    expect(snap.entries.map((e) => e.noteId)).toEqual(["note-a"]);
    expect(snap.canGoBack).toBe(false);
    expect(snap.canGoForward).toBe(false);
  });

  it("reverts pending navigation cursor if target load fails", () => {
    recordNoteVisit({ noteId: "note-a", title: "A" });
    recordNoteVisit({ noteId: "note-b", title: "B" });
    const prevIndex = getNoteHistorySnapshot().index;

    const target = stepNoteHistory("back");
    expect(target?.noteId).toBe("note-a");
    revertPendingNoteHistory(prevIndex);

    expect(getNoteHistorySnapshot().index).toBe(prevIndex);
    expect(getNoteHistorySnapshot().canGoBack).toBe(true);
    expect(getNoteHistorySnapshot().canGoForward).toBe(false);
  });
});
