// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAllNotebooks, getAllNotes, getAllTags, putNote, putNotebooks, putTags, setCurrentUser } from "@/lib/localStore";
import { syncNow } from "@/lib/syncEngine";
import type { Note, Notebook, Tag } from "@/types";

// Exercise syncNow with the real cache, not a source-text assertion.
// The cached entities are deliberately absent from a successful remote listing.
describe("syncEngine snapshot deletion safety", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    localStorage.setItem("nowen-server-url", "https://sync.test");
    setCurrentUser("alice");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json([])));
  });
  afterEach(() => {
    setCurrentUser(null);
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("does not delete local notebooks or tags missing from a remote listing", async () => {
    await putNotebooks([{ id: "cached-notebook", workspaceId: null } as unknown as Notebook]);
    await putTags([{ id: "cached-tag", workspaceId: null } as unknown as Tag]);
    await putNote({ id: "cached-note", workspaceId: null, content: "仅存的正文", version: 1, __detailCached: true } as unknown as Note);

    const outcome = await syncNow();

    expect(outcome.ok).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect((await getAllNotebooks()).map((row) => row.id)).toEqual(["cached-notebook"]);
    expect((await getAllTags()).map((row) => row.id)).toEqual(["cached-tag"]);
    expect(await getAllNotes()).toMatchObject([{ id: "cached-note", content: "仅存的正文" }]);
  });
});
