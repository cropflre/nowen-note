import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { installMobileLocalFirstBridge } from "@/lib/mobileLocalFirstBridge";
import {
  clearFolderUnlockTokens, forgetUnlockedFolder, rememberUnlockedFolder,
  KNOWLEDGE_TREE_PASSWORD_NOTES_LOCKED_EVENT, createNoteFolderPasswordResolver,
} from "@/lib/knowledgeTreePassword";
import type { NativeDatabase } from "@/lib/nativeDatabase";
import type { NativeLocalRepository } from "@/lib/nativeLocalRepository";
import type { Note } from "@/types";
import { unsentLocalNoteKey } from "@/lib/nativeLocalNoteOrigin";

// jsdom 的 Blob 没有 arrayBuffer，读不了文件头。
vi.mock("@/lib/photoUploadMime", () => ({ resolvePhotoUploadMime: async (file: File) => file.type }));
vi.mock("@/lib/mobileLocalModuleBridge", () => ({ installMobileLocalModuleBridge: () => () => {} }));
vi.mock("@/lib/mobileLocalAdvancedTaskBridge", () => ({ installMobileLocalAdvancedTaskBridge: () => () => {} }));
vi.mock("@/lib/mobileLocalAttachmentFolderBridge", () => ({ installMobileLocalAttachmentFolderBridge: () => () => {} }));
vi.mock("@/lib/mobileLocalNoteRelationsBridge", () => ({ installMobileLocalNoteRelationsBridge: () => () => {} }));

const token = (payload: object) => `header.${btoa(JSON.stringify(payload))}.signature`;
const folder = (id: string, parentId: string | null, protectedFolder = false) => ({
  id, parentId, resourceId: id, resourceType: "notebook", nodeType: "folder",
  workspaceId: null, isPasswordProtected: protectedFolder ? 1 : 0,
}) as KnowledgeTreeNode;
const note = (id: string, notebookId: string) => ({
  id, notebookId, workspaceId: null, title: id, content: "private body",
  contentText: "private preview", version: 1,
}) as Note;
const notes = [note("private", "inner"), note("ordinary", "public")];
const confirmed = [{ noteId: "private", folderIds: ["outer", "inner"] }, { noteId: "ordinary", folderIds: [] }];
let restore: (() => void) | undefined;
/** native_runtime_meta 的替身：按一个键读，或按一组键读。 */
const readMeta = (rows: Map<string, string>) => async (sql: string, values: unknown[] = []) => (sql.includes("json_each")
  ? JSON.parse(String(values[0])) as string[] : [String(values[0])]).filter((key) => rows.has(key)).map((key) => ({ key, value: rows.get(key) }));

function setup(deviceOnly = false) {
  const nodes = [folder("outer", null, true), folder("inner", "outer", true), folder("public", null),
    ...notes.map((item) => ({ id: `note:${item.id}`, resourceId: item.id, resourceType: "note",
      parentId: item.notebookId, workspaceId: null, isDeleted: 0,
      access: { capabilities: { canView: true } } }) as KnowledgeTreeNode)];
  const remoteTree = vi.spyOn(knowledgeTreeApi, "listForWorkspace").mockResolvedValue({ nodes });
  const authorize = vi.spyOn(api, "getNoteSlim").mockResolvedValue(notes[0]);
  const repository = {
    listLocalTreeDrafts: vi.fn(async () => []),
    listPersonalTreeOverrides: vi.fn(async () => []),
    listPersonalTreeFolderDrafts: vi.fn(async () => []),
    listNotebooksForWorkspace: vi.fn(async () => []),
    hydrateAuthorizedNote: vi.fn(async (incoming: Note) => incoming),
    notes: { get: vi.fn(async (id: string) => notes.find((item) => item.id === id)) },
    listNotesForWorkspace: vi.fn(async () => notes),
    listNotesWithTags: vi.fn(async () => notes),
    searchNotes: vi.fn(async () => notes.map((item) => ({ ...item, snippet: item.contentText }))),
  } as unknown as NativeLocalRepository;
  const snapshots = new Map<string, string>();
  const db = {
    run: vi.fn(async (_sql: string, values: unknown[]) => {
      snapshots.set(String(values[0]), String(values[1]));
      return { changes: 1 };
    }),
    query: vi.fn(readMeta(snapshots)),
  } as unknown as NativeDatabase;
  if (deviceOnly) localStorage.setItem("nowen-mobile-force-local-mode", "1");
  restore = installMobileLocalFirstBridge(repository, db, "user");
  return { remoteTree, authorize, repository, nodes, snapshots, db };
}

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  localStorage.setItem("nowen-token", token({ userId: "user" }));
  Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } });
});
afterEach(() => { restore?.(); restore = undefined; vi.restoreAllMocks(); Reflect.deleteProperty(window, "Capacitor"); });

describe("attachments of a note that only the server has so far", () => {
  const file = new File(["%PDF"], "report.pdf", { type: "application/pdf" });
  const save = vi.fn<[{ noteId: string }], Promise<{ id: string; mimeType: string }>>(async () => ({ id: "local", mimeType: "application/pdf" }));

  beforeEach(() => { save.mockClear(); });

  it("DCC-002: Word 导入刚在服务器建好的笔记，附件直接交给服务器；本机已有的笔记仍先存本机", async () => {
    const server = vi.spyOn(api.attachments, "upload").mockResolvedValue({ id: "remote", url: "/api/attachments/remote" } as never);
    const { repository } = setup();
    Object.assign(repository, { attachments: { save, resolveUrl: vi.fn(async () => null) } });
    expect((await api.attachments.upload("just-created", file)).id).toBe("remote");
    expect(server).toHaveBeenCalledWith("just-created", file, undefined);
    expect(save).not.toHaveBeenCalled();
    await api.attachments.upload("ordinary", file);
    expect(save.mock.calls[0][0]).toMatchObject({ noteId: "ordinary" });
    expect(server).toHaveBeenCalledTimes(1);
  });

  it("DCC-006: 仅此设备模式从不把附件发给服务器", async () => {
    const server = vi.spyOn(api.attachments, "upload").mockResolvedValue({ id: "remote" } as never);
    const { repository } = setup(true);
    save.mockRejectedValueOnce(new Error("附件所属笔记不存在"));
    Object.assign(repository, { attachments: { save, resolveUrl: vi.fn(async () => null) } });
    await expect(api.attachments.upload("just-created", file)).rejects.toThrow("附件所属笔记不存在");
    expect(server).not.toHaveBeenCalled();
  });
});

describe("closing a note that is still being edited", () => {
  it("DCC-002: 移入回收站或锁定之前，编辑器里最后几个字先写进本机", async () => {
    const { repository } = setup();
    const written: unknown[] = [];
    Object.assign(repository.notes, { update: vi.fn(async (_noteId: string, fields: Partial<Note>) => { written.push(fields); }) });
    const editor = (event: Event) => {
      expect((event as CustomEvent).detail).toEqual({ noteId: "ordinary" });
      void api.updateNote("ordinary", { version: 1, content: "最后几个字" });
    };
    window.addEventListener("nowen:before-note-switch", editor);
    await api.updateNote("ordinary", { isTrashed: 1 });
    await api.updateNote("ordinary", { isLocked: 1 });
    window.removeEventListener("nowen:before-note-switch", editor);
    const typed = expect.objectContaining({ content: "最后几个字" });
    expect(written).toEqual([typed, { isTrashed: 1 }, typed, { isLocked: 1 }]);
  });
});

describe("signed-in Android folder password access", () => {
  it("opens an explicitly restored ordinary personal body before the server acknowledges its folder restore", async () => {
    const { repository, remoteTree, authorize } = setup();
    const owner = { source: "owner", capabilities: { canView: true } } as KnowledgeTreeNode["access"];
    const parent = { ...folder("public", null), userId: "user", isDeleted: 1, access: owner };
    const child = { id: "note:ordinary", resourceId: "ordinary", resourceType: "note", parentId: "public",
      userId: "user", workspaceId: null, isDeleted: 1, sortOrder: 0, access: owner } as KnowledgeTreeNode;
    remoteTree.mockResolvedValue({ nodes: [parent, child], passwordAuthorizedNotes: [] });
    vi.mocked(repository.listPersonalTreeOverrides).mockResolvedValue([
      { ...parent, isDeleted: 0, localLifecycle: "restore" }, { ...child, isDeleted: 0, localLifecycle: "restore" },
    ]);
    await expect(api.getNote("ordinary")).resolves.toMatchObject({ id: "ordinary" });
    expect(authorize).not.toHaveBeenCalled();
    remoteTree.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(api.getNote("ordinary")).resolves.toMatchObject({ id: "ordinary" });
  });

  it.each(["move", "shared", "protected", "missing-parent", "malformed", "live-protection"])(
    "does not let a local restore bypass %s authorization", async (state) => {
      const { repository, remoteTree, authorize } = setup();
      const owner = { source: "owner", capabilities: { canView: true } } as KnowledgeTreeNode["access"];
      const parent = { ...folder("public", null, state === "protected"), userId: "user", isDeleted: 1, access: owner };
      const child = { id: "note:ordinary", resourceId: "ordinary", resourceType: "note", parentId: "public",
        userId: "user", workspaceId: null, isDeleted: 1, sortOrder: 0,
        access: state === "shared" ? { ...owner, source: "inherited" } : owner } as KnowledgeTreeNode;
      remoteTree.mockResolvedValue({ nodes: state === "missing-parent" ? [child] : [parent, child],
        passwordAuthorizedNotes: state === "malformed" ? null as never
          : state === "live-protection" ? [{ noteId: "ordinary", folderIds: ["protected-ancestor"] }] : [] });
      vi.mocked(repository.listPersonalTreeOverrides).mockResolvedValue([
        { ...parent, isDeleted: 0, localLifecycle: state === "move" ? undefined : "restore" },
        { ...child, isDeleted: 0, localLifecycle: state === "move" ? undefined : "restore" },
      ]);
      await expect(api.getNote("ordinary")).rejects.toThrow();
      expect(authorize).not.toHaveBeenCalled();
    },
  );

  it("reads a locally created root with live server proofs and after losing the first Push response", async () => {
    const { repository, remoteTree, snapshots, db, authorize } = setup();
    const root = { ...note("local-root", "hidden-root"), userId: "user", isTrashed: 0, treeParentId: null };
    vi.mocked(repository.notes.get).mockResolvedValue(root);
    vi.mocked(repository.listLocalTreeDrafts).mockResolvedValue([root]);
    snapshots.set("localTreeDraft:personal:local-root", "null");
    vi.mocked(db.query).mockImplementation(async (sql, values = []) => sql.includes("sync_outbox") ? [{ id: "queued" }] as never
      : readMeta(snapshots)(sql, values) as never);
    remoteTree.mockResolvedValue({ nodes: [], passwordAuthorizedNotes: [] });
    await expect(api.getNote(root.id)).resolves.toMatchObject({ id: root.id });
    remoteTree.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(api.getNote(root.id)).resolves.toMatchObject({ id: root.id });
    expect(authorize).not.toHaveBeenCalled();
  });

  it("persists an authorized personal tree body before returning and then edits locally", async () => {
    const incoming = { ...note("hydrate-body", "public"), userId: "user" };
    vi.spyOn(api, "getNote").mockResolvedValue(incoming);
    vi.spyOn(api, "getNotebooks").mockResolvedValue([{ id: "public", userId: "user", workspaceId: null }] as never);
    const remoteUpdate = vi.spyOn(api, "updateNote");
    const { repository, authorize, remoteTree, nodes } = setup();
    authorize.mockResolvedValue(incoming);
    remoteTree.mockResolvedValue({ nodes: [...nodes, { id: `note:${incoming.id}`, resourceType: "note", resourceId: incoming.id,
      parentId: "public", workspaceId: null, isDeleted: 0, access: { capabilities: { canView: true } } } as KnowledgeTreeNode] });
    vi.mocked(repository.hydrateAuthorizedNote).mockImplementation(async (value) => {
      vi.mocked(repository.notes.get).mockResolvedValue(value);
      return value;
    });
    repository.notes.update = vi.fn(async () => ({ id: incoming.id, savedAt: "now" }));
    await expect(api.getNote(incoming.id)).resolves.toEqual(incoming);
    expect(repository.hydrateAuthorizedNote).toHaveBeenCalledWith(incoming, expect.objectContaining({ id: "public" }));
    await api.updateNote(incoming.id, { content: "offline edit" });
    expect(repository.notes.update).toHaveBeenCalledWith(incoming.id, { content: "offline edit" });
    expect(remoteUpdate).not.toHaveBeenCalled();
  });

  it("does not persist or return a remote body after its native session is disposed", async () => {
    const incoming = { ...note("late-body", "public"), userId: "user" };
    let finish!: (value: Note) => void;
    const remoteGet = vi.spyOn(api, "getNote").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const { repository, authorize } = setup();
    authorize.mockResolvedValue(incoming);
    const read = api.getNote(incoming.id);
    const rejected = expect(read).rejects.toThrow("会话已改变");
    await vi.waitFor(() => expect(remoteGet).toHaveBeenCalled());
    restore?.(); restore = undefined;
    finish(incoming);
    await rejected;
    expect(repository.hydrateAuthorizedNote).not.toHaveBeenCalled();
  });

  it("opens and saves a server-tree note missing from Native SQLite without creating a duplicate", async () => {
    const incoming = note("just-created-on-server", "public");
    const remoteGet = vi.spyOn(api, "getNote").mockResolvedValue(incoming);
    const remoteUpdate = vi.spyOn(api, "updateNote").mockResolvedValue({ ...incoming, title: "updated" });
    const remoteDelete = vi.spyOn(api, "deleteNote").mockResolvedValue({ success: true });
    const remoteDuplicate = vi.spyOn(api, "duplicateNote").mockResolvedValue({
      ...incoming, id: "copy", tags: [], treeNodeId: "tree-copy", treeParentId: null,
    });
    const { repository, authorize } = setup();
    authorize.mockImplementation(async (id: string) => ({ ...incoming, id }));

    await expect(api.getNote(incoming.id)).resolves.toEqual(incoming);
    expect(authorize).toHaveBeenCalledWith(incoming.id);
    expect(remoteGet).toHaveBeenCalledWith(incoming.id);
    expect(repository.notes.get).toHaveBeenCalledWith(incoming.id);

    await expect(api.updateNote(incoming.id, { title: "updated", version: 1 }))
      .resolves.toMatchObject({ title: "updated" });
    expect(remoteUpdate).toHaveBeenCalledWith(incoming.id, { title: "updated", version: 1 });
    await api.deleteNote(incoming.id);
    expect(remoteDelete).toHaveBeenCalledWith(incoming.id);
    await api.duplicateNote(incoming.id);
    expect(remoteDuplicate).toHaveBeenCalledWith(incoming.id);
  });

  it("fails closed when server authorization rejects a note missing locally", async () => {
    const remoteGet = vi.spyOn(api, "getNote").mockResolvedValue(note("denied-remote", "public"));
    const { authorize } = setup();
    authorize.mockRejectedValue(Object.assign(new Error("not found or forbidden"), { status: 404 }));

    await expect(api.getNote("denied-remote")).rejects.toThrow("not found or forbidden");
    expect(remoteGet).not.toHaveBeenCalled();
  });

  it("keeps device-only notes local and never queries the remote server", async () => {
    const remoteGet = vi.spyOn(api, "getNote").mockResolvedValue(note("only-remote", "public"));
    setup(true);
    await expect(api.getNote("only-remote")).rejects.toThrow("笔记不存在");
    expect(remoteGet).not.toHaveBeenCalled();
  });

  it("keeps malformed navigation cycles fail-closed even with live confirmation", async () => {
    const { remoteTree, nodes } = setup();
    remoteTree.mockResolvedValue({
      nodes: nodes.map((node) => node.id === "public" ? { ...node, parentId: "note:ordinary" } : node),
      passwordAuthorizedNotes: confirmed,
    });
    expect(await api.getNotes()).toEqual([]);
    await expect(api.getNote("ordinary")).rejects.toThrow("目录密码状态无法确认");
  });

  it.each(["partial", "entire"])("checks the authoritative protection chain when navigation hides the %s parent chain", async (hidden) => {
    const { remoteTree, authorize, nodes } = setup();
    const projected = nodes.filter((node) => node.id !== "outer" && (hidden !== "entire" || node.id !== "inner"))
      .map((node) => node.id === "inner" || (hidden === "entire" && node.resourceId === "private")
        ? { ...node, parentId: null } : node);
    remoteTree.mockResolvedValue({ nodes: projected, passwordAuthorizedNotes: confirmed });
    rememberUnlockedFolder("inner", token({ userId: "user" }));
    expect((await api.getNotes()).map((item) => item.id)).toEqual(["ordinary"]);
    await expect(api.getNote("private")).rejects.toMatchObject({ code: "FOLDER_UNLOCK_REQUIRED" });
    rememberUnlockedFolder("outer", token({ userId: "user" }));
    expect((await api.getNotes()).map((item) => item.id)).toEqual(["private", "ordinary"]);
    expect(authorize).not.toHaveBeenCalled();
    await api.getNote("private");
    expect(authorize).toHaveBeenCalledWith("private");
  });

  it.each([
    ["all notes", () => api.getNotes()],
    ["favorites", () => api.getNotes({ isFavorite: "1" })],
    ["tag", () => api.getNotesWithTag("tag")],
    ["multiple tags", () => api.getNotesWithTags(["tag-a", "tag-b"])],
    ["search snippets", () => api.search("private")],
    ["search suggestions", () => api.searchNotes("private")],
  ])("uses live folder confirmation for %s", async (_name, read) => {
    const { remoteTree, authorize, nodes } = setup();
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    remoteTree.mockResolvedValue({ nodes, passwordAuthorizedNotes: confirmed });
    expect((await read()).map((item) => item.id)).toEqual(["private", "ordinary"]);
    expect(authorize).not.toHaveBeenCalled();
  });

  it.each(["missing", "deleted", "denied"])("does not authorize a %s live note from folder confirmation alone", async (state) => {
    const { remoteTree, authorize, nodes } = setup();
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    const changed = nodes.flatMap((node) => node.resourceId !== "private" ? [node] : state === "missing" ? [] : [{
      ...node, isDeleted: state === "deleted" ? 1 : 0,
      access: { ...node.access, capabilities: { ...node.access.capabilities, canView: state !== "denied" } },
    }]);
    remoteTree.mockResolvedValue({ nodes: changed, passwordAuthorizedNotes: confirmed });
    expect((await api.getNotes()).map((item) => item.id)).toEqual(["ordinary"]);
    expect(authorize).not.toHaveBeenCalled();
  });

  it("fails closed for malformed live confirmation", async () => {
    const { remoteTree, authorize, nodes } = setup();
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    remoteTree.mockResolvedValue({ nodes, passwordAuthorizedNotes: null as unknown as typeof confirmed });
    expect(await api.getNotes()).toEqual([]);
    expect(authorize).not.toHaveBeenCalled();
  });

  it("authorizes 200 previews from the live tree without per-note requests, but still checks an opened body", async () => {
    const { remoteTree, authorize, repository, nodes } = setup();
    const many = Array.from({ length: 200 }, (_, index) => note(`private-${index}`, "inner"));
    vi.mocked(repository.listNotesForWorkspace).mockResolvedValue(many);
    remoteTree.mockResolvedValue({ nodes: [...nodes, ...many.map((item) => ({
      id: `note:${item.id}`, resourceId: item.id, resourceType: "note", parentId: "inner",
      workspaceId: null, isDeleted: 0, access: { capabilities: { canView: true } },
    }) as KnowledgeTreeNode)], passwordAuthorizedNotes: [...confirmed,
      ...many.map((item) => ({ noteId: item.id, folderIds: ["outer", "inner"] }))] });
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    expect(await api.getNotes()).toEqual(many);
    expect(remoteTree).toHaveBeenCalledTimes(1);
    expect(authorize).not.toHaveBeenCalled();
    await api.getNote("private");
    expect(authorize).toHaveBeenCalledWith("private");
  });

  it("列表再长也只读一次本机标记，不逐篇查，结果和逐篇判断一样", async () => {
    const { repository, remoteTree, nodes, snapshots, db } = setup();
    const many = Array.from({ length: 500 }, (_, index) => note(`plain-${index}`, "public"));
    // 三种需要本机标记才放行的笔记：目录树里还没有的新笔记、服务端证明里没有的新草稿，以及标记对不上的草稿。
    const unsent = note("unsent", "public"), draft = note("draft", "public"), moved = note("moved-draft", "public"), unknown = note("unknown", "public");
    vi.mocked(repository.listNotesForWorkspace).mockResolvedValue([...many, unsent, draft, moved, unknown]);
    const live = [...many, draft, moved].map((item) => ({ id: `note:${item.id}`, resourceId: item.id, resourceType: "note",
      parentId: "public", workspaceId: null, isDeleted: 0, access: { capabilities: { canView: true } } }) as KnowledgeTreeNode);
    remoteTree.mockResolvedValue({ nodes: [...nodes, ...live], passwordAuthorizedNotes: many.map((item) => ({ noteId: item.id, folderIds: [] })) });
    snapshots.set(unsentLocalNoteKey("personal", "unsent"), "1");
    snapshots.set("localTreeDraft:personal:draft", JSON.stringify("public"));
    snapshots.set("localTreeDraft:personal:moved-draft", JSON.stringify("elsewhere"));
    vi.mocked(db.query).mockClear();
    const listed = await api.getNotes({});
    expect(listed.map((item) => item.id)).toEqual([...many.map((item) => item.id), "unsent", "draft"]);
    expect(vi.mocked(db.query).mock.calls.filter(([, values]) => /localTreeDraft|unsentLocalNote/.test(String(values?.[0])))).toHaveLength(1);
  });

  it("requires every ancestor to be confirmed by the server on each listing", async () => {
    const { remoteTree, authorize, nodes } = setup();
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    remoteTree.mockResolvedValue({ nodes, passwordAuthorizedNotes: [confirmed[1]] });
    expect((await api.getNotes()).map((item) => item.id)).toEqual(["ordinary"]);
    expect(authorize).not.toHaveBeenCalled();
    remoteTree.mockResolvedValue({ nodes, passwordAuthorizedNotes: [] });
    expect(await api.getNotes()).toEqual([]);
  });

  it("uses the live parent chain after a note moves to another locked folder", async () => {
    const { remoteTree, nodes } = setup();
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    remoteTree.mockResolvedValue({
      nodes: [...nodes.map((node) => node.resourceId === "private" ? { ...node, parentId: "other" } : node),
        folder("other", null, true)], passwordAuthorizedNotes: [{ noteId: "private", folderIds: ["other"] }, confirmed[1]],
    });
    expect((await api.getNotes()).map((item) => item.id)).toEqual(["ordinary"]);
  });

  it("does not reuse live unlock confirmation from an offline snapshot", async () => {
    const { remoteTree, authorize, nodes } = setup();
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    remoteTree.mockResolvedValue({ nodes, passwordAuthorizedNotes: confirmed });
    await api.getNotes();
    remoteTree.mockRejectedValue(new TypeError("Failed to fetch"));
    authorize.mockRejectedValue(new TypeError("Failed to fetch"));
    expect((await api.getNotes()).map((item) => item.id)).toEqual(["ordinary"]);
    expect(authorize).toHaveBeenCalledWith("private");
  });

  it("rejects a live confirmation if a folder was relocked and unlocked while the tree was pending", async () => {
    const { remoteTree, nodes } = setup();
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    let finish!: (value: Awaited<ReturnType<typeof knowledgeTreeApi.listForWorkspace>>) => void;
    remoteTree.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const read = api.getNotes();
    await vi.waitFor(() => expect(remoteTree).toHaveBeenCalled());
    clearFolderUnlockTokens();
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    finish({ nodes, passwordAuthorizedNotes: confirmed });
    expect((await read).map((item) => item.id)).toEqual(["ordinary"]);
  });

  it("limits old-server per-note authorization to four concurrent requests", async () => {
    const { remoteTree, authorize, repository, nodes } = setup();
    const many = Array.from({ length: 200 }, (_, index) => note(`private-${index}`, "inner"));
    vi.mocked(repository.listNotesForWorkspace).mockResolvedValue(many);
    remoteTree.mockResolvedValue({ nodes: [...nodes, ...many.map((item) => ({
      id: `note:${item.id}`, resourceId: item.id, resourceType: "note", parentId: "inner", workspaceId: null,
    }) as KnowledgeTreeNode)] });
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    let active = 0;
    let maximum = 0;
    authorize.mockImplementation(async () => {
      maximum = Math.max(maximum, ++active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      return notes[0];
    });
    expect(await api.getNotes()).toEqual(many);
    expect(authorize).toHaveBeenCalledTimes(200);
    expect(maximum).toBeLessThanOrEqual(4);
  });

  it("stops queued old-server requests on relock and removes previews approved earlier in the same read", async () => {
    const { remoteTree, authorize, repository, nodes } = setup();
    const many = Array.from({ length: 8 }, (_, index) => note(`private-${index}`, "inner"));
    vi.mocked(repository.listNotesForWorkspace).mockResolvedValue(many);
    remoteTree.mockResolvedValue({ nodes: [...nodes, ...many.map((item) => ({
      id: `note:${item.id}`, resourceId: item.id, resourceType: "note", parentId: "inner", workspaceId: null,
    }) as KnowledgeTreeNode)] });
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    const finishes: Array<(value: Note) => void> = [];
    authorize.mockImplementation(() => new Promise((resolve) => { finishes.push(resolve); }));
    const read = api.getNotes();
    await vi.waitFor(() => expect(authorize).toHaveBeenCalledTimes(4));
    finishes[0](notes[0]); finishes[1](notes[0]);
    await vi.waitFor(() => expect(authorize).toHaveBeenCalledTimes(6));
    clearFolderUnlockTokens();
    for (const finish of finishes.slice(2)) finish(notes[0]);
    expect(await read).toEqual([]);
    expect(authorize).toHaveBeenCalledTimes(6);
  });

  it("keeps a proven unsent local note readable across bridge restart, then denies fallback when its marker is revoked", async () => {
    const { remoteTree, nodes, snapshots, repository } = setup();
    snapshots.set(unsentLocalNoteKey("personal", "ordinary"), "1");
    remoteTree.mockResolvedValue({ nodes: nodes.filter((node) => node.resourceId !== "ordinary") });
    expect((await api.getNotes()).map((item) => item.id)).toEqual(["ordinary"]);
    await expect(api.getNote("ordinary")).resolves.toEqual(notes[1]);
    remoteTree.mockRejectedValue(new TypeError("Failed to fetch"));
    restore?.();
    const db = { query: vi.fn(readMeta(snapshots)) } as unknown as NativeDatabase;
    restore = installMobileLocalFirstBridge(repository, db, "user");
    await expect(api.getNote("ordinary")).resolves.toEqual(notes[1]);
    snapshots.delete(unsentLocalNoteKey("personal", "ordinary"));
    await expect(api.getNote("ordinary")).rejects.toThrow("目录密码状态无法确认");
  });

  it("does not use a marker from another workspace or an invalid marker value", async () => {
    const { remoteTree, nodes, snapshots } = setup();
    remoteTree.mockResolvedValue({ nodes: nodes.filter((node) => node.resourceId !== "ordinary") });
    snapshots.set(unsentLocalNoteKey("workspace:other", "ordinary"), "1");
    await expect(api.getNote("ordinary")).rejects.toThrow("目录密码状态无法确认");
    snapshots.set(unsentLocalNoteKey("personal", "ordinary"), "unknown");
    await expect(api.getNote("ordinary")).rejects.toThrow("目录密码状态无法确认");
  });

  it("a local marker still requires all inherited password ancestors to be unlocked", async () => {
    const { remoteTree, nodes, snapshots, authorize } = setup();
    remoteTree.mockResolvedValue({ nodes: nodes.filter((node) => node.resourceId !== "private") });
    snapshots.set(unsentLocalNoteKey("personal", "private"), "1");
    await expect(api.getNote("private")).rejects.toMatchObject({ code: "FOLDER_UNLOCK_REQUIRED" });
    rememberUnlockedFolder("inner", token({ userId: "user" }));
    await expect(api.getNote("private")).rejects.toMatchObject({ code: "FOLDER_UNLOCK_REQUIRED" });
    expect(authorize).not.toHaveBeenCalled();
  });

  it.each([
    ["all notes", () => api.getNotes()],
    ["favorites", () => api.getNotes({ isFavorite: "1" })],
    ["tag", () => api.getNotesWithTag("tag")],
    ["multiple tags", () => api.getNotesWithTags(["tag-a", "tag-b"])],
    ["search snippets", () => api.search("private")],
    ["search suggestions", () => api.searchNotes("private")],
  ])("hides a synced note missing from the cached tree in %s even when its notebook is public", async (_name, read) => {
    const { remoteTree, nodes } = setup();
    remoteTree.mockResolvedValue({ nodes: nodes.filter((node) => node.resourceId !== "ordinary") });
    await api.getNotes(); // persist an older snapshot lacking the synced note's real parent chain
    remoteTree.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await read()).toEqual([]);
    await expect(api.getNote("ordinary")).rejects.toThrow("目录密码状态无法确认");
    await expect(api.getNoteSlim("ordinary")).rejects.toThrow("目录密码状态无法确认");
  });
  it.each([
    ["all notes", () => api.getNotes()],
    ["favorites", () => api.getNotes({ isFavorite: "1" })],
    ["tag", () => api.getNotesWithTag("tag")],
    ["multiple tags", () => api.getNotesWithTags(["tag-a", "tag-b"])],
    ["search snippets", () => api.search("private")],
    ["search suggestions", () => api.searchNotes("private")],
  ])("hides locked descendants from %s", async (_name, read) => {
    setup();
    expect((await read()).map((item) => item.id)).toEqual(["ordinary"]);
  });

  it("requires every protected ancestor and revalidates the server token before returning local edits", async () => {
    const { authorize } = setup();
    await expect(api.getNote("private")).rejects.toMatchObject({ code: "FOLDER_UNLOCK_REQUIRED" });
    rememberUnlockedFolder("outer", token({ userId: "user", exp: Date.now() / 1000 + 3600 }));
    await expect(api.getNoteSlim("private")).rejects.toMatchObject({ code: "FOLDER_UNLOCK_REQUIRED" });
    rememberUnlockedFolder("inner", token({ userId: "user", exp: Date.now() / 1000 + 3600 }));
    await expect(api.getNote("private")).resolves.toEqual(notes[0]);
    expect(authorize).toHaveBeenCalledWith("private");
    clearFolderUnlockTokens();
    await expect(api.getNote("private")).rejects.toMatchObject({ code: "FOLDER_UNLOCK_REQUIRED" });
  });

  it("refuses stale tokens rejected by the server, including private previews", async () => {
    const { authorize } = setup();
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    const denied = Object.assign(new Error("folder locked"), { status: 403, code: "FOLDER_UNLOCK_REQUIRED" });
    authorize.mockRejectedValue(denied);
    await expect(api.getNote("private")).rejects.toBe(denied);
    expect((await api.getNotes()).map((item) => item.id)).toEqual(["ordinary"]);
  });

  it.each([
    { userId: "user", exp: Date.now() / 1000 - 60 },
    { userId: "another-account", exp: Date.now() / 1000 + 3600 },
  ])("refuses expired or another account's unlock tokens", async (payload) => {
    setup();
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token(payload));
    await expect(api.getNote("private")).rejects.toMatchObject({ code: "FOLDER_UNLOCK_REQUIRED" });
    expect((await api.getNotes()).map((item) => item.id)).toEqual(["ordinary"]);
  });

  it("refuses a protected body if its folder is relocked while server authorization is pending", async () => {
    const { authorize } = setup();
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    let finish!: (value: Note) => void;
    authorize.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const read = api.getNote("private");
    await vi.waitFor(() => expect(authorize).toHaveBeenCalled());
    clearFolderUnlockTokens();
    finish(notes[0]);
    await expect(read).rejects.toMatchObject({ code: "FOLDER_UNLOCK_REQUIRED" });
  });

  it("keeps ordinary notes readable offline using the server snapshot, but never authorizes protected bodies offline", async () => {
    const { remoteTree, authorize } = setup();
    await api.getNotes();
    remoteTree.mockRejectedValue(new TypeError("Failed to fetch"));
    authorize.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(api.getNote("ordinary")).resolves.toEqual(notes[1]);
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    await expect(api.getNote("private")).rejects.toThrow("Failed to fetch");
  });

  it("DCC-006: 服务器不回应时，受保护的笔记不出现在列表和搜索里，普通笔记 2 秒内可用，打开受保护的笔记有明确提示", async () => {
    const { remoteTree, authorize } = setup();
    await api.getNotes();
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    vi.useFakeTimers();
    try {
      remoteTree.mockImplementation(() => new Promise(() => undefined));
      authorize.mockImplementation(() => new Promise(() => undefined));
      const within = async <T,>(work: Promise<T>, ms: number) => {
        let done = false;
        const result = work.finally(() => { done = true; });
        result.catch(() => undefined);
        await vi.advanceTimersByTimeAsync(ms);
        expect(done).toBe(true);
        return result;
      };
      expect((await within(api.getNotes(), 2_000)).map(({ id }) => id)).toEqual(["ordinary"]);
      expect((await within(api.search("private") as Promise<Array<{ id: string }>>, 2_000)).map(({ id }) => id)).toEqual(["ordinary"]);
      expect((await within(api.getNotesWithTag("tag"), 2_000)).map(({ id }) => id)).toEqual(["ordinary"]);
      expect((await within(api.getNote("ordinary"), 2_000)).id).toBe("ordinary");
      await expect(within(api.getNote("private"), 6_500)).rejects.toMatchObject({ code: "FOLDER_CONFIRM_TIMEOUT" });
    } finally { vi.useRealTimers(); }
  });

  it("does not replace missing password metadata with an unprotected local projection", async () => {
    const { remoteTree } = setup();
    remoteTree.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(api.getNote("private")).rejects.toThrow();
  });

  it("keeps device-only notes local without server authorization", async () => {
    const { remoteTree, authorize } = setup(true);
    await expect(api.getNote("private")).resolves.toEqual(notes[0]);
    expect((await api.getNotes()).map((item) => item.id)).toEqual(["private", "ordinary"]);
    expect(remoteTree).not.toHaveBeenCalled(); expect(authorize).not.toHaveBeenCalled();
  });

  it("invalidates an already opened protected note when any ancestor is relocked", async () => {
    setup();
    for (const id of ["outer", "inner"]) rememberUnlockedFolder(id, token({ userId: "user" }));
    await api.getNote("private");
    const events: string[][] = [];
    const listener = (event: Event) => events.push((event as CustomEvent<{ noteIds: string[] }>).detail.noteIds);
    window.addEventListener(KNOWLEDGE_TREE_PASSWORD_NOTES_LOCKED_EVENT, listener);
    try {
      forgetUnlockedFolder("outer");
      expect(events).toEqual([["private"]]);
      restore?.(); restore = undefined;
      clearFolderUnlockTokens();
      expect(events).toHaveLength(1);
    } finally { window.removeEventListener(KNOWLEDGE_TREE_PASSWORD_NOTES_LOCKED_EVENT, listener); }
  });

  it("uses the real cross-type parent chain, and refuses missing ancestors or cycles", () => {
    const { nodes } = setup();
    const privateNode = nodes.find((node) => node.resourceId === "private")!;
    const child = { ...privateNode, id: "note:child", resourceId: "child", parentId: privateNode.id };
    const childNote = { id: "child", notebookId: "public" };
    expect(createNoteFolderPasswordResolver([...nodes, child])(childNote)).toEqual(["inner", "outer"]);
    expect(createNoteFolderPasswordResolver([...nodes, child])(childNote, true)).toEqual(["inner", "outer"]);
    expect(createNoteFolderPasswordResolver(nodes)({ id: "new-local-note", notebookId: "inner" })).toBeNull();
    expect(createNoteFolderPasswordResolver(nodes)({ id: "new-local-note", notebookId: "inner" }, true)).toEqual(["inner", "outer"]);
    expect(createNoteFolderPasswordResolver([child])(childNote)).toBeNull();
    expect(createNoteFolderPasswordResolver([{ ...child, parentId: child.id }])(childNote)).toBeNull();
    expect(createNoteFolderPasswordResolver([{ ...folder("public", null), isPasswordProtected: undefined }])(childNote)).toBeNull();
  });
});
