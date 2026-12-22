// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACKNOWLEDGED_DRAFT_CLEAR_GRACE_MS,
  clearAllDrafts,
  clearDraft,
  clearDraftForEncryptionConversion,
  discardDraft,
  hasStoredDraft,
  loadDraft,
  markDraftAcknowledged,
  newestKeptDraft,
  reviewDraftsOnOpen,
  saveDraft,
} from "@/lib/draftStorage";

describe("draft conflict preservation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-02T12:00:00.000Z"));
    localStorage.clear();
    clearAllDrafts();
  });

  afterEach(() => {
    clearAllDrafts();
    vi.useRealTimers();
  });

  it("does not silently rebase identical stale content to a newer server revision", () => {
    const now = Date.now();
    saveDraft({
      noteId: "note-1",
      editorMode: "md",
      title: "Title",
      content: "stale local body",
      contentText: "stale local body",
      baseVersion: 3,
      savedAt: now,
    });

    saveDraft({
      noteId: "note-1",
      editorMode: "md",
      title: "Title",
      content: "stale local body",
      contentText: "stale local body",
      baseVersion: 9,
      savedAt: now + 100,
    });

    expect(loadDraft("note-1")).toEqual(expect.objectContaining({
      baseVersion: 3,
      serverVersion: 9,
      conflicted: true,
    }));
  });

  it("never lets generic save-success cleanup delete an unresolved conflicted draft", () => {
    saveDraft({
      noteId: "note-conflicted-clear",
      editorMode: "md",
      title: "Local title",
      content: "local unresolved body",
      contentText: "local unresolved body",
      baseVersion: 3,
      savedAt: Date.now(),
      conflicted: true,
      serverVersion: 9,
    });

    expect(clearDraft("note-conflicted-clear")).toBe(false);
    expect(loadDraft("note-conflicted-clear")).toEqual(expect.objectContaining({
      content: "local unresolved body",
      conflicted: true,
    }));
  });

  it("allows a genuinely changed local body to start a new draft lineage", () => {
    const now = Date.now();
    saveDraft({
      noteId: "note-1",
      editorMode: "md",
      title: "Title",
      content: "old local body",
      contentText: "old local body",
      baseVersion: 3,
      savedAt: now,
      conflicted: true,
    });
    saveDraft({
      noteId: "note-1",
      editorMode: "md",
      title: "Title",
      content: "new explicit edit",
      contentText: "new explicit edit",
      baseVersion: 9,
      savedAt: now + 100,
    });

    expect(loadDraft("note-1")).toEqual(expect.objectContaining({
      content: "new explicit edit",
      baseVersion: 9,
    }));
    expect(loadDraft("note-1")?.conflicted).toBeUndefined();
  });

  it("keeps a matching acknowledged draft during the editor debounce grace period", () => {
    const savedAt = Date.now();
    saveDraft({
      noteId: "note-ack",
      editorMode: "tiptap",
      title: "Title",
      content: "persisted body",
      contentText: "persisted body",
      baseVersion: 4,
      savedAt,
    });
    markDraftAcknowledged({
      noteId: "note-ack",
      title: "Title",
      content: "persisted body",
      contentText: "persisted body",
      serverVersion: 5,
    });

    expect(clearDraft("note-ack")).toBe(true);
    expect(loadDraft("note-ack")?.content).toBe("persisted body");

    vi.advanceTimersByTime(ACKNOWLEDGED_DRAFT_CLEAR_GRACE_MS - 1);
    expect(loadDraft("note-ack")?.content).toBe("persisted body");
    vi.advanceTimersByTime(1);
    expect(loadDraft("note-ack")).toBeNull();
  });

  it("does not let an older ACK clear a newer local draft", () => {
    const savedAt = Date.now();
    saveDraft({
      noteId: "note-race",
      editorMode: "tiptap",
      title: "Title",
      content: "sent body",
      contentText: "sent body",
      baseVersion: 10,
      savedAt,
    });
    markDraftAcknowledged({
      noteId: "note-race",
      title: "Title",
      content: "sent body",
      contentText: "sent body",
      serverVersion: 11,
    });
    expect(clearDraft("note-race")).toBe(true);

    saveDraft({
      noteId: "note-race",
      editorMode: "tiptap",
      title: "Title",
      content: "new unsent body",
      contentText: "new unsent body",
      baseVersion: 11,
      savedAt: savedAt + 1,
    });
    vi.advanceTimersByTime(ACKNOWLEDGED_DRAFT_CLEAR_GRACE_MS * 2);

    expect(loadDraft("note-race")).toEqual(expect.objectContaining({
      content: "new unsent body",
      savedAt: savedAt + 1,
    }));
  });

  it("refuses immediate cleanup when the current draft differs from the ACK body", () => {
    saveDraft({
      noteId: "note-mismatch",
      editorMode: "md",
      title: "Title",
      content: "new local body",
      contentText: "new local body",
      baseVersion: 12,
      savedAt: Date.now(),
    });
    markDraftAcknowledged({
      noteId: "note-mismatch",
      title: "Title",
      content: "older server body",
      contentText: "older server body",
      serverVersion: 13,
    });

    expect(clearDraft("note-mismatch")).toBe(false);
    vi.advanceTimersByTime(ACKNOWLEDGED_DRAFT_CLEAR_GRACE_MS * 2);
    expect(loadDraft("note-mismatch")?.content).toBe("new local body");
  });

  const draftOf = (content: string, extra: Partial<Parameters<typeof saveDraft>[0]> = {}) => ({
    noteId: "note-open", editorMode: "md" as const, title: "Title", content, contentText: content, baseVersion: 4, savedAt: Date.now(), ...extra,
  });
  const note = (content: string) => ({ id: "note-open", title: "Title", content });

  it.each([
    ["is conflicted", { conflicted: true, serverVersion: 9 }],
    ["is based on a newer version than the note shown", { baseVersion: 9 }],
    ["is two years old", { savedAt: Date.parse("2024-08-02T12:00:00.000Z") }],
    ["differs only in its title", { title: "Local title", content: "server" }],
  ])("offers a differing draft that %s, and later edits cannot overwrite it", (_what, extra) => {
    const draft = draftOf("local", extra);
    saveDraft(draft);
    expect(reviewDraftsOnOpen(note("server"), false)).toMatchObject(extra);

    saveDraft(draftOf("typed after opening"));
    expect(newestKeptDraft(note("typed after opening"))).toMatchObject({ content: draft.content, title: draft.title });
  });

  it("deletes a draft that is the note's body, but not while a change of the note still waits to be sent", () => {
    saveDraft(draftOf("same"));
    expect(reviewDraftsOnOpen(note("same"), true)).toBeNull();
    expect(loadDraft("note-open")).not.toBeNull();
    expect(reviewDraftsOnOpen(note("same"), false)).toBeNull();
    expect(loadDraft("note-open")).toBeNull();
  });

  it("does not offer text the server confirmed before the page was closed, although another device changed the note since", () => {
    saveDraft(draftOf("confirmed"));
    markDraftAcknowledged({ noteId: "note-open", title: "Title", content: "confirmed", serverVersion: 5 });
    clearDraft("note-open"); // The page closes within the grace period.
    expect(reviewDraftsOnOpen(note("newer from the phone"), false)).toBeNull();
    expect(hasStoredDraft("note-open")).toBe(false);
  });

  it("keeps several differing drafts until each is discarded, and drops one the note has caught up with", () => {
    saveDraft(draftOf("first"));
    reviewDraftsOnOpen(note("server"), false);
    vi.advanceTimersByTime(1000);
    saveDraft(draftOf("second"));
    const newest = reviewDraftsOnOpen(note("server"), false)!;
    expect(newest.content).toBe("second");
    discardDraft(newest);
    expect(newestKeptDraft(note("server"))?.content).toBe("first");
    expect(newestKeptDraft(note("first"))).toBeNull();
    expect(newestKeptDraft(note("server"))).toBeNull();
  });

  it("frees full storage from confirmed drafts only", () => {
    saveDraft(draftOf("confirmed", { noteId: "note-done" }));
    markDraftAcknowledged({ noteId: "note-done", title: "Title", content: "confirmed", serverVersion: 5 });
    clearDraft("note-done");
    saveDraft(draftOf("unsaved work", { noteId: "note-old", savedAt: 1 }));
    const original = Storage.prototype.setItem;
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === "nowen-draft-note-open" && localStorage.getItem("nowen-draft-note-done")) throw new DOMException("full", "QuotaExceededError");
      original.call(this, key, value);
    });
    saveDraft(draftOf("new"));
    setItem.mockRestore();
    expect(loadDraft("note-open")?.content).toBe("new");
    expect(loadDraft("note-old")?.content).toBe("unsaved work");
  });

  it("removes kept plain text when a note is encrypted", () => {
    saveDraft(draftOf("secret"));
    reviewDraftsOnOpen(note("server"), false);
    clearDraftForEncryptionConversion("note-open");
    expect(hasStoredDraft("note-open")).toBe(false);
    expect(Object.keys(localStorage).filter((key) => key.includes("note-open"))).toEqual([]);
  });
});
