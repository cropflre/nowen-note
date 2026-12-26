import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { NowenClient } from "../dist/index.js";

async function requestedQuery(params) {
  let listUrl;
  const client = new NowenClient({
    baseUrl: "https://notes.example",
    fetch: async (input) => {
      listUrl = new URL(String(input));
      return new Response("[]", { headers: { "Content-Type": "application/json" } });
    },
  });
  client.setToken("nkn_test");
  assert.deepEqual(await client.listNotes(params), []);
  assert.equal(listUrl.pathname, "/api/notes");
  return Object.fromEntries(listUrl.searchParams);
}

test("listNotes sends every filter it accepts", async () => {
  assert.deepEqual(await requestedQuery(), {});
  assert.deepEqual(await requestedQuery({
    workspaceId: "team-1",
    notebookId: "book-1",
    isFavorite: true,
    isTrashed: true,
    tagId: "tag-1",
    tagIds: ["tag-2", "tag-3"],
    search: "关键词",
    dateFrom: "2026-12-01",
    dateTo: "2026-12-26",
    sortBy: "updatedAt",
    sortOrder: "asc",
    limit: 20,
  }), {
    workspaceId: "team-1",
    notebookId: "book-1",
    isFavorite: "1",
    isTrashed: "1",
    tagId: "tag-1",
    tagIds: "tag-2,tag-3",
    search: "关键词",
    dateFrom: "2026-12-01",
    dateTo: "2026-12-26",
    sortBy: "updatedAt",
    sortOrder: "asc",
    limit: "20",
  });
});

test("ListNotesParams declares nothing that listNotes leaves out", async () => {
  const declarations = await readFile(new URL("../dist/types.d.ts", import.meta.url), "utf8");
  const body = declarations.match(/interface ListNotesParams \{([\s\S]*?)\n\}/)[1];
  assert.deepEqual([...body.matchAll(/^\s+(\w+)\?:/gm)].map((match) => match[1]).sort(), [
    "dateFrom", "dateTo", "isFavorite", "isTrashed", "limit", "notebookId", "search",
    "sortBy", "sortOrder", "tagId", "tagIds", "workspaceId",
  ]);
});
