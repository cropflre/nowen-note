import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { knowledgeTreeApi } from "@/lib/knowledgeTreeApi";
import { api } from "@/lib/api";
import { installMobileLocalKnowledgeTreeBridge } from "@/lib/mobileLocalKnowledgeTreeBridge";
import type { NativeDatabase } from "@/lib/nativeDatabase";
import type { NativeLocalRepository } from "@/lib/nativeLocalRepository";
import { unpackTreeSnapshot } from "@/lib/nativeTreeSnapshot";
import type { NoteListItem, Notebook } from "@/types";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const now = "2026-08-27T00:00:00.000Z";

function notebook(input: Partial<Notebook> & Pick<Notebook, "id" | "name">): Notebook {
  const { id, name, ...rest } = input;
  return {
    userId: "mobile-local-user",
    workspaceId: null,
    parentId: null,
    description: null,
    icon: "📁",
    color: null,
    sortOrder: 0,
    isExpanded: 1,
    createdAt: now,
    updatedAt: now,
    ...rest,
    id,
    name,
  };
}

function note(input: Partial<NoteListItem> & Pick<NoteListItem, "id" | "notebookId" | "title">): NoteListItem {
  const { id, notebookId, title, ...rest } = input;
  return {
    userId: "mobile-local-user",
    workspaceId: null,
    contentText: "",
    contentFormat: "tiptap-json",
    isPinned: 0,
    isFavorite: 0,
    isLocked: 0,
    isArchived: 0,
    isTrashed: 0,
    version: 1,
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
    ...rest,
    id,
    notebookId,
    title,
  };
}

let restoreBridge: (() => void) | null = null;

afterEach(() => {
  restoreBridge?.();
  restoreBridge = null;
  vi.restoreAllMocks();
});

function createRepository() {
  const notebooks: Notebook[] = [
    notebook({ id: "folder-1", name: "本地目录 A" }),
    notebook({ id: "folder-2", name: "本地目录 B", sortOrder: 1 }),
  ];
  const notes: NoteListItem[] = [
    note({ id: "note-1", notebookId: "folder-1", title: "本地笔记" }),
  ];

  const repository = {
    listPersonalTreeOverrides: vi.fn(async () => []),
    listPersonalTreeFolderDrafts: vi.fn(async () => []),
    listLocalTreeDrafts: vi.fn(async () => []),
    listNotebooksForWorkspace: vi.fn(async () => notebooks),
    listNotesForWorkspace: vi.fn(async (_workspaceId?: string, query?: { includeTrashed?: boolean }) => (
      query?.includeTrashed ? notes : notes.filter((item) => item.isTrashed !== 1)
    )),
    notebooks: {
      create: vi.fn(async (input: Partial<Notebook> & { id: string }) => {
        notebooks.push(notebook({ ...input, id: input.id, name: input.name || "未命名文件夹" }));
        return { id: input.id, savedAt: now };
      }),
      update: vi.fn(async (id: string, patch: Partial<Notebook>) => {
        const item = notebooks.find((candidate) => candidate.id === id);
        if (!item) throw new Error("笔记本不存在");
        Object.assign(item, patch, { updatedAt: now });
        return { id, savedAt: now };
      }),
      remove: vi.fn(async (id: string) => {
        const item = notebooks.find((candidate) => candidate.id === id);
        if (item) Object.assign(item, { isDeleted: 1, updatedAt: now });
      }),
    },
    notes: {
      create: vi.fn(async (input: Partial<NoteListItem> & { id: string }) => {
        notes.push(note({
          ...input,
          id: input.id,
          notebookId: input.notebookId || "",
          title: input.title || "无标题笔记",
        }));
        return { id: input.id, savedAt: now };
      }),
      update: vi.fn(async (id: string, patch: Partial<NoteListItem>) => {
        const item = notes.find((candidate) => candidate.id === id);
        if (!item) throw new Error("笔记不存在");
        Object.assign(item, patch, { updatedAt: now });
        return { id, savedAt: now };
      }),
    },
    reorderNotes: vi.fn(async (items: Array<{ id: string; sortOrder: number }>) => {
      for (const item of items) {
        const target = notes.find((candidate) => candidate.id === item.id);
        if (target) target.sortOrder = item.sortOrder;
      }
    }),
    reorderNotebooks: vi.fn(async (items: Array<{ id: string; sortOrder: number }>) => {
      for (const item of items) {
        const target = notebooks.find((candidate) => candidate.id === item.id);
        if (target) target.sortOrder = item.sortOrder;
      }
    }),
  } as unknown as NativeLocalRepository;

  return { repository, notebooks, notes };
}

describe("mobile local knowledge tree bridge", () => {
  it("restores the last server tree with cross-type parents after a signed-in device goes offline", async () => {
    const { repository } = createRepository();
    const metadata = new Map<string, string>();
    const db = {
      run: vi.fn(async (_sql: string, values: unknown[]) => {
        metadata.set(String(values[0]), String(values[1]));
        return { changes: 1 };
      }),
      query: vi.fn(async (sql: string, values: unknown[]) => sql.includes("native_runtime_meta")
        ? (metadata.has(String(values[0])) ? [{ value: metadata.get(String(values[0])) }] : [])
        : []),
    } as unknown as NativeDatabase;
    const remoteNode = { id: "mindmap:map-1", workspaceId: null,
      parentId: "note:note-1", resourceType: "mindmap" };
    const remoteList = vi.spyOn(knowledgeTreeApi, "listForWorkspace")
      .mockResolvedValueOnce({ nodes: [remoteNode] as never, passwordAuthorizedNotes: [{ noteId: "note-1", folderIds: ["folder-1"] }] })
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));

    restoreBridge = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: false }, db);
    expect(await knowledgeTreeApi.listForWorkspace("personal")).toEqual({
      nodes: [remoteNode], passwordAuthorizedNotes: [{ noteId: "note-1", folderIds: ["folder-1"] }],
    });
    expect([...metadata.values()].map((value) => JSON.parse(value))).toEqual([[remoteNode]]);
    restoreBridge();
    restoreBridge = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: false }, db);
    expect(await knowledgeTreeApi.listForWorkspace("personal")).toEqual({ nodes: [remoteNode] });
    expect(remoteList).toHaveBeenCalledTimes(2);
    expect(repository.listNotebooksForWorkspace).not.toHaveBeenCalled();
  });

  it("目录没变化时不再整份读写离线快照，快照被别处改过或删掉时重新存", async () => {
    const { repository } = createRepository();
    const raw = new DatabaseSync(":memory:"), key = "knowledgeTreeSnapshot:v1:personal:0";
    raw.exec("CREATE TABLE native_runtime_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL,updatedAt TEXT NOT NULL)");
    const db = {
      run: vi.fn(async (sql: string, values: string[]) => ({ changes: Number(raw.prepare(sql).run(...values).changes) })),
      query: vi.fn(async (sql: string, values: string[]) => sql.includes("native_runtime_meta") ? raw.prepare(sql).all(...values) : []),
    };
    const wholeReads = () => db.query.mock.calls.filter(([sql, values]) => /SELECT value/.test(sql) && values?.[0] === key).length;
    const stored = () => raw.prepare("SELECT value,updatedAt FROM native_runtime_meta WHERE key=?").get(key) as { value: string; updatedAt: string };
    // 超过三百个节点，走按列去重的存法。
    const nodes = Array.from({ length: 400 }, (_, i) => ({ id: `note:note-${i}`, workspaceId: null, parentId: null, resourceType: "note", resourceId: `note-${i}` })) as never[];
    let answer = nodes;
    const remote = vi.spyOn(knowledgeTreeApi, "listForWorkspace").mockImplementation(async () => ({ nodes: answer }));
    const install = () => { restoreBridge = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: false }, db as unknown as NativeDatabase); };
    install();

    await knowledgeTreeApi.listForWorkspace("personal");
    expect(unpackTreeSnapshot(stored().value)).toEqual(nodes);
    expect(db.run).toHaveBeenCalledTimes(1);
    await knowledgeTreeApi.listForWorkspace("personal");
    await knowledgeTreeApi.listForWorkspace("personal");
    expect(db.run).toHaveBeenCalledTimes(1);

    // 重新打开应用后服务器给的是内容相同的新数组：交给 SQLite 比较，不改写，也不把旧快照读回来。
    raw.prepare("UPDATE native_runtime_meta SET updatedAt='2026-12-01T00:00:00.000Z'").run();
    answer = structuredClone(nodes);
    await knowledgeTreeApi.listForWorkspace("personal");
    await knowledgeTreeApi.listForWorkspace("personal");
    expect(stored().updatedAt).toBe("2026-12-01T00:00:00.000Z");
    expect(db.run).toHaveBeenCalledTimes(2);
    expect(wholeReads()).toBe(0);

    raw.exec("DELETE FROM native_runtime_meta");
    await knowledgeTreeApi.listForWorkspace("personal");
    expect(unpackTreeSnapshot(stored().value)).toEqual(nodes);
    raw.exec("UPDATE native_runtime_meta SET value='[]',updatedAt='2026-12-24T00:00:00.000Z'");
    await knowledgeTreeApi.listForWorkspace("personal");
    expect(unpackTreeSnapshot(stored().value)).toEqual(nodes);

    // 断网时从这份快照给出完整目录。
    remote.mockRejectedValue(new TypeError("Failed to fetch"));
    expect((await knowledgeTreeApi.listForWorkspace("personal")).nodes).toHaveLength(400);
  });

  it("核对笔记类型时只看表格这类特殊笔记，之后只看类型变过的，普通笔记不逐篇去查", async () => {
    const { repository } = createRepository();
    const backfill = vi.fn<unknown[], Promise<number>>(async () => 0);
    Object.assign(repository, { backfillRemoteNoteTypes: backfill });
    const node = (id: string, noteType: string) => ({ id: `note:${id}`, workspaceId: null, parentId: null, resourceType: "note", resourceId: id, noteType });
    let answer = [node("a", "normal"), node("b", "excel"), node("c", "normal")];
    vi.spyOn(knowledgeTreeApi, "listForWorkspace").mockImplementation(async () => ({ nodes: answer as never[] }));
    restoreBridge = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: false }, { run: vi.fn(async () => ({ changes: 1 })), query: vi.fn(async () => []) } as unknown as NativeDatabase);

    await knowledgeTreeApi.listForWorkspace("personal");
    expect(backfill.mock.calls).toEqual([["personal", [{ noteId: "b", noteType: "excel" }]]]);
    answer = [node("a", "word"), node("b", "normal"), node("c", "normal"), node("d", "normal")];
    await knowledgeTreeApi.listForWorkspace("personal");
    expect(backfill.mock.calls[1]).toEqual(["personal", [{ noteId: "a", noteType: "word" }, { noteId: "b", noteType: "normal" }]]);
    answer = structuredClone(answer);
    await knowledgeTreeApi.listForWorkspace("personal");
    expect(backfill).toHaveBeenCalledTimes(2);
  });

  it("keeps offline snapshots isolated by workspace and refuses locally revoked access", async () => {
    const { repository } = createRepository();
    const metadata = new Map<string, string>();
    let accessStatus = "active";
    const db = {
      run: vi.fn(async (sql: string, values: unknown[]) => {
        if (sql.includes("UPDATE sync_workspace_scopes")) {
          accessStatus = "access_revoked";
          return { changes: 1 };
        }
        metadata.set(String(values[0]), String(values[1]));
        return { changes: 1 };
      }),
      query: vi.fn(async (sql: string, values: unknown[]) => {
        if (sql.includes("sync_workspace_scopes")) return [{ accessStatus }];
        if (sql.includes("native_runtime_meta") && metadata.has(String(values[0]))) {
          return [{ value: metadata.get(String(values[0])) }];
        }
        return [];
      }),
    } as unknown as NativeDatabase;
    const remoteNode = { id: "mindmap:ws-map", workspaceId: "ws-a", parentId: "note:ws-note" };
    const remoteList = vi.spyOn(knowledgeTreeApi, "listForWorkspace")
      .mockResolvedValueOnce({ nodes: [remoteNode] as never })
      .mockRejectedValue(new TypeError("Failed to fetch"));

    restoreBridge = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: false }, db);
    expect((await knowledgeTreeApi.listForWorkspace("ws-a")).nodes).toEqual([remoteNode]);
    expect((await knowledgeTreeApi.listForWorkspace("ws-a")).nodes).toEqual([remoteNode]);
    await expect(knowledgeTreeApi.listForWorkspace("ws-b")).rejects.toThrow("目录权限和密码信息尚未缓存");
    const denied = Object.assign(new Error("forbidden"), { status: 403 });
    remoteList.mockRejectedValueOnce(denied);
    await expect(knowledgeTreeApi.listForWorkspace("ws-a")).rejects.toBe(denied);
    expect(accessStatus).toBe("access_revoked");
    await expect(knowledgeTreeApi.listForWorkspace("ws-a")).rejects.toThrow("离线访问权未确认");
    expect(remoteList).toHaveBeenCalledTimes(5);
  });

  it("rejects a server tree containing nodes from another workspace", async () => {
    const { repository } = createRepository();
    const db = {
      run: vi.fn(),
      query: vi.fn(),
    } as unknown as NativeDatabase;
    vi.spyOn(knowledgeTreeApi, "listForWorkspace").mockResolvedValue({ nodes: [
      { id: "mindmap:foreign", workspaceId: "ws-b" },
    ] as never });

    restoreBridge = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: false }, db);
    await expect(knowledgeTreeApi.listForWorkspace("ws-a")).rejects.toThrow("空间不匹配");
    expect(db.run).not.toHaveBeenCalled();
    expect(repository.listNotebooksForWorkspace).not.toHaveBeenCalled();
  });

  it("uses the server tree in signed-in mode so cross-type placement and shared nodes remain visible", async () => {
    const { repository } = createRepository();
    const remote = { id: "mindmap:map-1", parentId: "note:note-1", resourceType: "mindmap" };
    const remoteList = vi.spyOn(knowledgeTreeApi, "list").mockResolvedValue({ nodes: [remote] as never });
    const remoteShared = vi.spyOn(knowledgeTreeApi, "listShared").mockResolvedValue({ nodes: [remote] as never });

    restoreBridge = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: false });
    expect((await knowledgeTreeApi.list()).nodes).toEqual([remote]);
    expect((await knowledgeTreeApi.listShared()).nodes).toEqual([remote]);
    expect(remoteList).toHaveBeenCalledOnce();
    expect(remoteShared).toHaveBeenCalledOnce();
    expect(repository.listNotebooksForWorkspace).not.toHaveBeenCalled();
  });

  it("refuses a password-free local projection when a signed-in device has no server snapshot", async () => {
    const { repository } = createRepository();
    const remoteList = vi.spyOn(knowledgeTreeApi, "list").mockRejectedValue(new TypeError("Failed to fetch"));
    restoreBridge = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: false });

    await expect(knowledgeTreeApi.list()).rejects.toThrow("目录权限和密码信息尚未缓存");
    expect(repository.listNotebooksForWorkspace).not.toHaveBeenCalled();

    const denied = Object.assign(new Error("forbidden"), { status: 403 });
    remoteList.mockRejectedValue(denied);
    await expect(knowledgeTreeApi.list()).rejects.toBe(denied);
    expect(repository.listNotebooksForWorkspace).not.toHaveBeenCalled();

    const malformed = new TypeError("Cannot read properties of undefined");
    remoteList.mockRejectedValue(malformed);
    await expect(knowledgeTreeApi.list()).rejects.toBe(malformed);
    expect(repository.listNotebooksForWorkspace).not.toHaveBeenCalled();
  });

  it("lists local notebooks and notes without requesting the remote registry", async () => {
    const { repository } = createRepository();
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    restoreBridge = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: true });
    const result = await knowledgeTreeApi.list();
    const shared = await knowledgeTreeApi.listShared();

    expect(repository.listNotesForWorkspace).toHaveBeenCalledWith(
      undefined, expect.objectContaining({ metadataOnly: true }),
    );
    expect(result.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "notebook:folder-1", parentId: null, resourceId: "folder-1" }),
      expect.objectContaining({ id: "note:note-1", parentId: "notebook:folder-1", resourceId: "note-1" }),
    ]));
    expect(shared.nodes).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("persists create, rename, move, reorder and delete through the native repository only", async () => {
    const { repository, notes } = createRepository();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    restoreBridge = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: true });

    const folder = await knowledgeTreeApi.create({
      parentId: "notebook:folder-1",
      nodeType: "folder",
      title: "离线子目录",
    });
    expect(folder.resourceType).toBe("notebook");
    expect(folder.parentId).toBe("notebook:folder-1");

    const created = await knowledgeTreeApi.create({
      parentId: folder.id,
      nodeType: "note",
      title: "离线创建",
    });
    expect(created.resourceType).toBe("note");
    expect(created.parentId).toBe(folder.id);

    const renamed = await knowledgeTreeApi.update(created.id, { title: "离线重命名" });
    expect(renamed).toEqual(expect.objectContaining({ title: "离线重命名" }));

    const moved = await knowledgeTreeApi.move(created.id, { parentId: "notebook:folder-2", sortOrder: 7 });
    expect(moved).toEqual(expect.objectContaining({ parentId: "notebook:folder-2", sortOrder: 7 }));

    await knowledgeTreeApi.reorder([{ id: created.id, sortOrder: 2 }]);
    expect(notes.find((item) => `note:${item.id}` === created.id)?.sortOrder).toBe(2);

    const removed = await knowledgeTreeApi.remove(created.id, "subtree");
    expect(removed.affectedNodeIds).toContain(created.id);
    expect(notes.find((item) => `note:${item.id}` === created.id)?.isTrashed).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("仅此设备模式新建 Word 和演示文稿时记下类型，表格说明需要连接服务器", async () => {
    const { repository, notes } = createRepository();
    restoreBridge = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: true });
    const create = (nodeType: "word" | "ppt" | "excel" | "sheet") => knowledgeTreeApi.create({ parentId: "notebook:folder-1", nodeType, title: nodeType });

    await create("word");
    await create("ppt");
    expect(notes.slice(1).map((item) => [item.noteType, item.contentFormat])).toEqual([["word", "tiptap-json"], ["ppt", "ppt-json"]]);
    for (const nodeType of ["excel", "sheet"] as const) await expect(create(nodeType)).rejects.toThrow("表格需要连接服务器");
    expect(notes).toHaveLength(3);
  });

  it("blocks unsupported note-parent and server ACL operations before any remote request", async () => {
    const { repository } = createRepository();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    restoreBridge = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: true });

    await expect(knowledgeTreeApi.create({
      parentId: "note:note-1",
      nodeType: "note",
      title: "不应创建",
    })).rejects.toMatchObject({ code: "MOBILE_LOCAL_UNSUPPORTED" });

    const permissions = await knowledgeTreeApi.getPermissions("note:note-1");
    expect(permissions.direct).toEqual([]);
    await expect(knowledgeTreeApi.setAccessMode("note:note-1", "restricted"))
      .rejects.toMatchObject({ code: "MOBILE_LOCAL_UNSUPPORTED" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("persists local mind map placement and trash without creating a note", async () => {
    const { repository } = createRepository();
    const maps: Array<{ id: string; userId: string; workspaceId: null; title: string; starred: number; createdAt: string; updatedAt: string }> = [];
    const placements = new Map<string, { parentId: string | null; sortOrder: number; isDeleted: number }>();
    const db = {
      run: vi.fn(async (sql: string, values: unknown[] = []) => {
        const id = String(values[0] || "");
        if (sql.startsWith("INSERT INTO mobile_local_mindmap_tree")) {
          const current = placements.get(id) || { parentId: null, sortOrder: 0, isDeleted: 0 };
          if (sql.includes("(mindmapId,parentId,sortOrder)")) placements.set(id, { ...current, parentId: values[1] as string | null, sortOrder: Number(values[2]) });
          else if (sql.includes("(mindmapId,parentId)")) placements.set(id, { ...current, parentId: values[1] as string | null });
          else if (sql.includes("(mindmapId,isDeleted)")) placements.set(id, { ...current, isDeleted: 1 });
          else if (sql.includes("(mindmapId,sortOrder)")) placements.set(id, { ...current, sortOrder: Number(values[1]) });
        } else if (sql.startsWith("UPDATE mobile_local_mindmap_tree SET isDeleted=0")) {
          const current = placements.get(id);
          if (current) current.isDeleted = 0;
        }
        return { changes: 1 };
      }),
      query: vi.fn(async (sql: string) => {
        if (!sql.includes("FROM mindmaps m LEFT JOIN mobile_local_mindmap_tree")) return [];
        return maps.flatMap((map) => {
          const placement = placements.get(map.id);
          if (placement?.isDeleted && sql.includes("AND COALESCE(t.isDeleted,0)=0")) return [];
          return [{ ...map, treeParentId: placement?.parentId || null, treeSortOrder: placement?.sortOrder || 0, treeIsDeleted: placement?.isDeleted || 0 }];
        });
      }),
    } as unknown as NativeDatabase;
    vi.spyOn(api, "createMindMap").mockImplementation(async ({ title }) => {
      const map = { id: "map-1", userId: "mobile-local-user", workspaceId: null, title: title || "无标题导图", starred: 0, createdAt: now, updatedAt: now };
      maps.push(map);
      return { ...map, data: "{}" };
    });
    vi.spyOn(api, "updateMindMap").mockImplementation(async (id, patch) => {
      const map = maps.find((item) => item.id === id)!;
      map.title = patch.title || map.title;
      return { ...map, data: "{}" };
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    restoreBridge = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: true }, db);

    const created = await knowledgeTreeApi.create({ parentId: "notebook:folder-1", nodeType: "mindmap", title: "离线脑图" });
    expect(created).toEqual(expect.objectContaining({ id: "mindmap:map-1", parentId: "notebook:folder-1", resourceType: "mindmap" }));
    expect(repository.notes.create).not.toHaveBeenCalled();
    expect((await knowledgeTreeApi.list()).nodes.find((node) => node.id === created.id)?.parentId).toBe("notebook:folder-1");

    await knowledgeTreeApi.move(created.id, { parentId: "notebook:folder-2", sortOrder: 4 });
    expect((await knowledgeTreeApi.list()).nodes.find((node) => node.id === created.id)).toEqual(expect.objectContaining({ parentId: "notebook:folder-2", sortOrder: 4 }));
    await knowledgeTreeApi.update(created.id, { title: "已改名脑图" });
    await knowledgeTreeApi.reorder([{ id: created.id, sortOrder: 8 }]);
    expect((await knowledgeTreeApi.list()).nodes.find((node) => node.id === created.id)).toEqual(expect.objectContaining({ title: "已改名脑图", sortOrder: 8 }));
    const removed = await knowledgeTreeApi.remove(created.id, "subtree");
    expect(removed.affectedNodeIds).toContain(created.id);
    expect((await knowledgeTreeApi.list()).nodes.some((node) => node.id === created.id)).toBe(false);
    expect((await knowledgeTreeApi.list(true)).nodes.find((node) => node.id === created.id)?.isDeleted).toBe(1);
    await knowledgeTreeApi.restore(created.id);
    expect((await knowledgeTreeApi.list()).nodes.find((node) => node.id === created.id)?.parentId).toBe("notebook:folder-2");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("服务器没有回应时先用手机里的目录", () => {
  const node = (id: string, title = id) => ({ id: `note:${id}`, workspaceId: null, parentId: null, resourceType: "note", resourceId: id, title });
  const key = "knowledgeTreeSnapshot:v1:personal:0";
  const never = () => new Promise<never>(() => undefined);

  function setup(snapshot?: unknown, workspaceStatus = "active") {
    const { repository } = createRepository();
    const metadata = new Map<string, string>(snapshot === undefined ? [] : [[key, typeof snapshot === "string" ? snapshot : JSON.stringify(snapshot)]]);
    const access = { status: workspaceStatus };
    const writes: string[] = [];
    const db = {
      run: vi.fn(async (sql: string, values: unknown[]) => {
        if (sql.includes("UPDATE sync_workspace_scopes")) access.status = "access_revoked";
        else {
          const [id, value] = values.map(String);
          if (metadata.get(id) === value) return { changes: 0 };
          writes.push(id); metadata.set(id, value);
        }
        return { changes: 1 };
      }),
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        if (sql.includes("sync_workspace_scopes")) return [{ accessStatus: access.status }];
        return sql.includes("native_runtime_meta") && metadata.has(String(values[0])) ? [{ value: metadata.get(String(values[0])) }] : [];
      }),
    } as unknown as NativeDatabase;
    const remote = vi.spyOn(knowledgeTreeApi, "listForWorkspace");
    const refreshed = vi.fn();
    const onChange = (event: Event) => refreshed((event as CustomEvent).detail.reason);
    window.addEventListener("nowen:knowledge-tree-changed", onChange);
    const install = () => {
      const restore = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: false }, db);
      restoreBridge = () => { restore(); window.removeEventListener("nowen:knowledge-tree-changed", onChange); };
      return restore;
    };
    return { metadata, access, writes, remote, refreshed, install };
  }

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("最多等 1.5 秒就用快照，30 秒内不再逐次等待，后台请求同时只有一个", async () => {
    const { remote, install } = setup([node("saved")]);
    remote.mockImplementation(never);
    install();
    let first: unknown;
    void knowledgeTreeApi.listForWorkspace("personal").then((tree) => { first = tree.nodes; });
    await vi.advanceTimersByTimeAsync(1_499);
    expect(first).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(first).toEqual([node("saved")]);

    const started = Date.now();
    for (let index = 0; index < 5; index++) expect((await knowledgeTreeApi.listForWorkspace("personal")).nodes).toEqual([node("saved")]);
    expect(Date.now()).toBe(started);
    await vi.advanceTimersByTimeAsync(28_000);
    expect(remote).toHaveBeenCalledTimes(1);
  });

  it("晚到的结果更新快照并通知界面刷新；内容没变时既不重写也不通知", async () => {
    const { remote, install, metadata, writes, refreshed } = setup([node("saved")]);
    const answers: Array<(value: unknown) => void> = [];
    remote.mockImplementation(() => new Promise((resolve) => { answers.push(resolve as never); }));
    install();
    const pending = knowledgeTreeApi.listForWorkspace("personal");
    await vi.advanceTimersByTimeAsync(1_500);
    await pending;
    answers[0]({ nodes: [node("saved"), node("added")], passwordAuthorizedNotes: [{ noteId: "added", folderIds: ["locked"] }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(refreshed.mock.calls).toEqual([["snapshot-refreshed"]]);
    expect(metadata.get(key)).toBe(JSON.stringify([node("saved"), node("added")]));
    expect(writes).toEqual([key]);

    expect((await knowledgeTreeApi.listForWorkspace("personal")).nodes).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(remote).toHaveBeenCalledTimes(2);
    answers[1]({ nodes: [node("saved"), node("added")] });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(writes).toEqual([key]);
    expect(refreshed).toHaveBeenCalledOnce();
    expect(remote).toHaveBeenCalledTimes(2);
  });

  it.each([502, 503, 504])("网关返回 %s 时和断网一样用快照", async (status) => {
    const { remote, install } = setup([node("saved")]);
    remote.mockRejectedValue(Object.assign(new Error("bad gateway"), { status }));
    install();
    expect((await knowledgeTreeApi.listForWorkspace("personal")).nodes).toEqual([node("saved")]);
  });

  it("500 是服务器的答复，不能当作断网去用快照", async () => {
    const { remote, install } = setup([node("saved")]);
    remote.mockRejectedValue(Object.assign(new Error("server error"), { status: 500 }));
    install();
    await expect(knowledgeTreeApi.listForWorkspace("personal")).rejects.toThrow("server error");
  });

  it.each([["没有快照", undefined], ["快照损坏", "{broken"], ["快照属于别的空间", [{ id: "note:x", workspaceId: "ws-b" }]]])(
    "%s时仍然等服务器，失败就报错，不当作没有密码", async (_name, snapshot) => {
      const { remote, install } = setup(snapshot);
      let fail!: (error: Error) => void;
      remote.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
      install();
      let settled = false;
      const pending = knowledgeTreeApi.listForWorkspace("personal").finally(() => { settled = true; });
      const rejected = expect(pending).rejects.toThrow("目录权限和密码信息尚未缓存");
      await vi.advanceTimersByTimeAsync(20_000);
      expect(settled).toBe(false);
      fail(new TypeError("Failed to fetch"));
      await rejected;
    },
  );

  it("晚到的 403 冻结团队空间并刷新界面，之后不再给出旧目录", async () => {
    const { remote, install, access, refreshed, metadata } = setup();
    metadata.set("knowledgeTreeSnapshot:v1:workspace:ws-a:0", JSON.stringify([{ ...node("team"), workspaceId: "ws-a" }]));
    let fail!: (error: Error) => void;
    remote.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    install();
    const pending = knowledgeTreeApi.listForWorkspace("ws-a");
    await vi.advanceTimersByTimeAsync(1_500);
    expect((await pending).nodes).toHaveLength(1);
    fail(Object.assign(new Error("forbidden"), { status: 403 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(access.status).toBe("access_revoked");
    expect(refreshed).toHaveBeenCalledOnce();
    remote.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(knowledgeTreeApi.listForWorkspace("ws-a")).rejects.toThrow("离线访问权未确认");
  });

  it("个人空间晚到的 403 也只通知一次，之后重新等服务器答复", async () => {
    const { remote, install, refreshed } = setup([node("saved")]);
    const denied = Object.assign(new Error("forbidden"), { status: 403 });
    remote.mockImplementation(() => new Promise((_resolve, reject) => { setTimeout(() => reject(denied), 3_000); }));
    install();
    const pending = knowledgeTreeApi.listForWorkspace("personal");
    await vi.advanceTimersByTimeAsync(1_500);
    expect((await pending).nodes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(refreshed).toHaveBeenCalledOnce();
    const again = expect(knowledgeTreeApi.listForWorkspace("personal")).rejects.toBe(denied);
    await vi.advanceTimersByTimeAsync(3_000);
    await again;
    expect(refreshed).toHaveBeenCalledOnce();
  });

  it("拆除本机数据层之后才回来的目录不写进原来的库", async () => {
    const { remote, install, writes, refreshed } = setup([node("saved")]);
    let answer!: (value: never) => void;
    remote.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const restore = install();
    const pending = knowledgeTreeApi.listForWorkspace("personal");
    await vi.advanceTimersByTimeAsync(1_500);
    await pending;
    restore();
    answer({ nodes: [node("other-account")] } as never);
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toEqual([]);
    expect(refreshed).not.toHaveBeenCalled();
  });

  it("共享目录和回收站也不会一直占着界面等服务器", async () => {
    const shared = vi.spyOn(knowledgeTreeApi, "listShared").mockImplementation(never);
    vi.spyOn(api.trash, "list").mockImplementation(never);
    const { remote, install } = setup([{ ...node("deleted"), isDeleted: 1, access: { capabilities: { canDelete: true } } }]);
    remote.mockImplementation(never);
    install();
    const results = Promise.allSettled([knowledgeTreeApi.listShared(), api.trash.list("personal")]);
    await vi.advanceTimersByTimeAsync(2_000);
    const [sharedResult, trashResult] = await results;
    expect(sharedResult.status).toBe("rejected");
    expect(trashResult).toMatchObject({ status: "fulfilled", value: { items: [{ resourceId: "deleted" }] } });
    await expect(knowledgeTreeApi.listShared()).rejects.toThrow();
    expect(shared).toHaveBeenCalledOnce();
  });
});
