// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

/** 假的实时连接，另一头是一份服务器房间。 */
const socket = vi.hoisted(() => ({
  open: true,
  answering: true,
  refuse: null as string | null,
  log: [] as string[],
  updates: [] as string[],
  listeners: new Map<string, Set<(message: Record<string, unknown>) => void>>(),
  rooms: new Map<string, Y.Doc>(),
}));
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const say = (type: string, message: Record<string, unknown> = {}) => {
  for (const listener of [...(socket.listeners.get(type) ?? [])]) listener({ type, ...message });
};
vi.mock("@/lib/realtime", async () => {
  const yjs = await import("yjs");
  return {
    base64ToUint8: (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0)),
    realtime: {
      isOpen: () => socket.open,
      connect: () => {},
      getSelfUserId: () => "alice",
      on: (type: string, listener: (message: Record<string, unknown>) => void) => {
        if (!socket.listeners.has(type)) socket.listeners.set(type, new Set());
        socket.listeners.get(type)!.add(listener);
        return () => { socket.listeners.get(type)!.delete(listener); };
      },
      yJoin: (noteId: string) => {
        if (!socket.open) return false;
        socket.log.push(`join ${noteId}`);
        if (socket.answering) queueMicrotask(() => {
          const room = socket.rooms.get(noteId)!;
          say("y:sync", { noteId, state: toBase64(yjs.encodeStateAsUpdate(room)), followsNotes: true });
        });
        return true;
      },
      yLeave: (noteId: string) => { socket.log.push(`leave ${noteId}`); },
      yAwareness: () => true,
      ySyncStep1: () => true,
      yUpdate: (noteId: string, update: Uint8Array, operationId: string) => {
        if (!socket.open) return false;
        socket.updates.push(noteId);
        queueMicrotask(() => {
          if (socket.refuse) return say("error", { noteId, operationId, code: socket.refuse });
          yjs.applyUpdate(socket.rooms.get(noteId)!, update);
          say("y:ack", { noteId, operationId });
        });
        return true;
      },
    },
  };
});
const server = vi.hoisted(() => ({ getNoteSlim: vi.fn(), getNote: vi.fn(), syncNow: vi.fn() }));
vi.mock("@/lib/api", () => ({
  api: { getNoteSlim: server.getNoteSlim, getNote: server.getNote }, getServerUrl: () => "", getCurrentWorkspace: () => "personal",
}));
vi.mock("@/lib/syncEngine", () => ({ syncNow: server.syncNow }));
const page = vi.hoisted(() => ({ setSyncStatus: vi.fn(), setLastSynced: vi.fn(), updateNoteInList: vi.fn() }));
vi.mock("@/store/AppContext", () => ({ useAppActions: () => page }));

import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { useYDoc } from "@/hooks/useYDoc";
import { clearQueue, discardNoteQueueItems, enqueue, getQueue } from "@/lib/offlineQueue";
import { setCurrentUser } from "@/lib/localStore";
import { deliverUnsentCollab } from "@/lib/yjsUnsentDelivery";
import { getYjsPersistenceScope } from "@/lib/yjsPersistenceName";
import { NowenYjsProvider } from "@/lib/yjsProvider";
import { forgetUnsentCollab, listUnsentCollab, waitingCollabNotes } from "@/lib/yjsUnsentNotes";
import { replaceSharedText } from "@/lib/textChanges";

const alice = { userId: "alice", username: "Alice" };
const unsentNotes = () => listUnsentCollab(getYjsPersistenceScope("alice")).map((note) => note.noteId);
/** 服务器上的笔记，正文取自房间。 */
const storedNote = (noteId: string) => ({ id: noteId, title: "标题", contentText: roomText(noteId), version: 7, updatedAt: "2026-12-24 01:02:03" });
const roomText = (noteId: string) => socket.rooms.get(noteId)!.getText("content").toString();
const until = (check: () => void) => vi.waitFor(check, { timeout: 4_000, interval: 5 });

describe("协同修改的收发", () => {
  const opened: NowenYjsProvider[] = [];
  function openNote(noteId: string) {
    const provider = new NowenYjsProvider(noteId, alice);
    opened.push(provider);
    return { provider, text: provider.doc.getText("content"), leave: () => provider.destroy() };
  }
  function room(noteId: string, content: string) {
    const doc = new Y.Doc();
    doc.getText("content").insert(0, content);
    socket.rooms.set(noteId, doc);
  }
  const goOffline = () => { socket.open = false; say("close"); };
  const goOnline = () => { socket.open = true; say("open"); };
  /** 连上以后断网写几个字，没送出就关掉，再恢复网络。 */
  async function leaveUnsent(noteId: string, content: string, words = "，离线写的") {
    room(noteId, content);
    const { provider, text, leave } = openNote(noteId);
    await until(() => expect(provider.getStatus()).toBe("synced"));
    goOffline();
    text.insert(text.length, words);
    leave();
    goOnline();
  }

  beforeEach(() => {
    Object.assign(socket, { open: true, answering: true, refuse: null, log: [], updates: [] });
    socket.listeners.clear();
    socket.rooms.clear();
    vi.stubGlobal("indexedDB", new IDBFactory());
    localStorage.clear();
    setCurrentUser("alice");
    localStorage.setItem("nowen-token", `x.${btoa(JSON.stringify({ userId: "alice" }))}.x`);
    server.getNoteSlim.mockReset().mockResolvedValue({ contentFormat: "markdown" });
    server.getNote.mockReset().mockImplementation(async (noteId: string) => storedNote(noteId));
    server.syncNow.mockReset();
    page.updateNoteInList.mockReset();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    for (const provider of opened.splice(0)) provider.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("DCC-006: online permission revocation stops sends, retains local draft, permits safe regrant recovery", async () => {
    room("team-revoked", "server body");
    const { provider, text } = openNote("team-revoked");
    await until(() => expect(provider.getStatus()).toBe("synced"));
    // A lost connection does not itself mean revocation or delete any offline data.
    goOffline();
    text.insert(text.length, " local pending");
    expect(unsentNotes()).toContain("team-revoked");
    // Simulate authoritative revocation arriving before reconnect can send edits.
    say("note:permission-changed", { noteId: "team-revoked", permission: null });
    socket.open = true;
    say("note:permission-changed", { noteId: "team-revoked", permission: "read" });
    await until(() => expect(provider.getStatus()).toBe("synced"));
    expect(text.toString()).toContain("local pending");
    expect(roomText("team-revoked")).toBe("server body");
    expect(socket.updates).not.toContain("team-revoked");
    expect(unsentNotes()).toContain("team-revoked");
    say("note:permission-changed", { noteId: "team-revoked", permission: "write" });
    await until(() => expect(roomText("team-revoked")).toBe("server body local pending"));
  });

  it("DCC-003: 没送到的协同修改登记在本机，服务器把它写回笔记才撤掉", async () => {
    room("n1", "正文");
    const { provider, text, leave } = openNote("n1");
    await until(() => expect(provider.getStatus()).toBe("synced"));
    expect(unsentNotes()).toEqual([]);

    goOffline();
    text.insert(2, "，离线写的");
    expect(unsentNotes()).toEqual(["n1"]);
    leave();
    expect(unsentNotes()).toEqual(["n1"]);

    goOnline();
    const again = openNote("n1");
    await until(() => expect(roomText("n1")).toBe("正文，离线写的"));
    await until(() => expect(again.provider.getDurabilityState().status).toBe("saved"));
    // 已经送到，只等写回笔记：不再算没送到的修改
    expect(unsentNotes()).toEqual(["n1"]);
    expect(waitingCollabNotes()).toEqual([]);
    say("y:persisted", { noteId: "n1", version: 2 });
    expect(unsentNotes()).toEqual([]);

    // 写回的消息到的时候又写了新的，那一份还没有写回
    say("y:persisted", { noteId: "n1", version: 3 });
    again.text.insert(0, "新的");
    say("y:persisted", { noteId: "n1", version: 3 });
    expect(unsentNotes()).toEqual(["n1"]);
    expect(waitingCollabNotes().map((note) => note.noteId)).toEqual(["n1"]);
  });

  it("早先的服务器不说有没有写回笔记，送到以后过一会儿就撤掉登记", async () => {
    room("n1", "正文");
    const { provider, text } = openNote("n1");
    await until(() => expect(provider.getStatus()).toBe("synced"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    text.insert(2, "，写好了");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(provider.getDurabilityState().status).toBe("saved");
    expect(unsentNotes()).toEqual(["n1"]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(unsentNotes()).toEqual([]);
  });

  it("DCC-002: 刚送到就离开，后台把离线副本换成服务器上的最新一版才撤掉登记；没换成就留着，断网再打开仍看得到", async () => {
    room("n1", "正文");
    const { provider, text, leave } = openNote("n1");
    await until(() => expect(provider.getStatus()).toBe("synced"));
    text.insert(2, "，最后一句");
    await until(() => expect(provider.getDurabilityState().status).toBe("saved"));
    leave();

    // 送到以后断了网，读到的只是本机缓存里的旧内容
    const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const updateList = vi.fn();
    await deliverUnsentCollab(alice, updateList);
    expect(updateList).not.toHaveBeenCalled();
    expect(unsentNotes()).toEqual(["n1"]);
    goOffline();
    const restored = vi.fn();
    const again = openNote("n1");
    again.provider.on("restored", restored);
    await until(() => expect(restored).toHaveBeenCalled());
    expect(again.text.toString()).toBe("正文，最后一句");
    again.leave();

    network.mockRestore();
    goOnline();
    await deliverUnsentCollab(alice, updateList);
    expect(updateList.mock.calls).toEqual([[storedNote("n1")]]);
    expect(storedNote("n1").contentText).toBe("正文，最后一句");
    expect(unsentNotes()).toEqual([]);
  });

  it("DCC-002: 写完马上离开笔记，不等服务器写回也会在后台补齐列表和离线副本", async () => {
    room("n1", "正文");
    let shared: ReturnType<typeof useYDoc> | undefined;
    const Page = () => { shared = useYDoc({ noteId: "n1", user: alice, enabled: true }); return null; };
    const root = createRoot(document.createElement("div"));
    root.render(createElement(Page));
    await until(() => expect(shared?.synced).toBe(true));
    shared!.doc!.getText("content").insert(2, "，最后一句");
    root.unmount();
    await until(() => expect(page.updateNoteInList.mock.calls).toEqual([[storedNote("n1")]]));
    expect(roomText("n1")).toBe("正文，最后一句");
    expect(unsentNotes()).toEqual([]);

    // 没有改动过就离开，不用再问服务器
    server.getNoteSlim.mockClear();
    shared = undefined;
    const reader = createRoot(document.createElement("div"));
    reader.render(createElement(Page));
    await until(() => expect(shared?.synced).toBe(true));
    reader.unmount();
    expect(server.getNoteSlim).not.toHaveBeenCalled();
  });

  it("DCC-002: 连不上服务器时重新打开，仍能看到自己协同写下的字", async () => {
    room("n1", "正文");
    const first = openNote("n1");
    await until(() => expect(first.provider.getStatus()).toBe("synced"));
    goOffline();
    first.text.insert(2, "，离线写的");
    first.leave();

    vi.stubGlobal("navigator", { onLine: false });
    const again = openNote("n1");
    const restored = vi.fn();
    again.provider.on("restored", restored);
    await until(() => expect(restored).toHaveBeenCalled());
    expect(again.text.toString()).toBe("正文，离线写的");
    expect(again.provider.isSyncedOnce()).toBe(false);

    // 没有未送出修改的笔记不提前交出本机副本：它可能比页面上的正文旧。
    room("n2", "第二篇");
    const other = openNote("n2");
    const early = vi.fn();
    other.provider.on("restored", early);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(early).not.toHaveBeenCalled();
  });

  it("DCC-003: 不打开那篇笔记，重新连上后也会把协同修改补送出去", async () => {
    await leaveUnsent("n1", "正文");
    await leaveUnsent("n2", "第二篇");
    socket.log = [];
    await deliverUnsentCollab(alice);
    expect(roomText("n1")).toBe("正文，离线写的");
    expect(roomText("n2")).toBe("第二篇，离线写的");
    expect(unsentNotes()).toEqual([]);
    expect(socket.log.sort()).toEqual(["join n1", "join n2", "leave n1", "leave n2"]);
    expect(getQueue()).toEqual([]);
  });

  it("DCC-004: 早先的版本把断网写的字从两条路各送一次，打开后只留一份", async () => {
    for (const [noteId, stored] of [["n1", "正文，离线写的"], ["n2", "正文，离线写的 ^blk_67199e4a-bd95-4ef9-aebc-1507a6ff1794"]]) {
      await leaveUnsent(noteId, "正文");
      forgetUnsentCollab(`${getYjsPersistenceScope("alice")}-${noteId}`);
      // 同一处修改已经由待发队列送到，服务器把它写进了房间
      replaceSharedText(socket.rooms.get(noteId)!.getText("content"), stored);
      const { provider, text } = openNote(noteId);
      await until(() => expect(provider.getDurabilityState().status).toBe("saved"));
      expect(text.toString()).toBe(stored);
      expect(roomText(noteId)).toBe(stored);
    }
  });

  it("DCC-004: 待发队列里还有这篇的正文时先不连协同，送到以后再连", async () => {
    await leaveUnsent("n1", "正文");
    enqueue({ type: "updateNote", noteId: "n1", url: "/notes/n1", method: "PUT", body: { content: "正文，离线写的", version: 1 } });
    socket.log = [];
    let shared: ReturnType<typeof useYDoc> | undefined;
    const Page = () => { shared = useYDoc({ noteId: "n1", user: alice, enabled: true }); return null; };
    const root = createRoot(document.createElement("div"));
    root.render(createElement(Page));
    await until(() => expect(shared).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(socket.log).toEqual([]);

    replaceSharedText(socket.rooms.get("n1")!.getText("content"), "正文，离线写的");
    clearQueue();
    await until(() => expect(shared?.synced).toBe(true));
    expect(shared!.doc!.getText("content").toString()).toBe("正文，离线写的");
    root.unmount();
  });

  it("补送时打开了那篇笔记，补送让位，不会把打开的页面带出房间", async () => {
    await leaveUnsent("n1", "正文");
    socket.answering = false;
    socket.log = [];
    const delivery = deliverUnsentCollab(alice);
    await until(() => expect(socket.log).toEqual(["join n1"]));
    socket.answering = true;
    const { provider } = openNote("n1");
    await delivery;
    await until(() => expect(provider.getDurabilityState().status).toBe("saved"));
    expect(socket.log).toEqual(["join n1", "leave n1", "join n1"]);
    expect(roomText("n1")).toBe("正文，离线写的");
  });

  it("DCC-004: 那篇笔记已经收不了协同修改时，整篇转进待同步队列，不会丢也不会盖掉别处的内容", async () => {
    for (const [noteId, answer] of [["gone", { status: 404 }], ["converted", { contentFormat: "tiptap-json" }], ["readonly", { contentFormat: "markdown" }]] as const) {
      await leaveUnsent(noteId, "正文", `，写在${noteId}`);
      server.getNoteSlim.mockImplementationOnce(async () => { if ("status" in answer) throw Object.assign(new Error("Not found"), answer); return answer; });
      if (noteId === "readonly") socket.refuse = "forbidden";
      await deliverUnsentCollab(alice);
      expect(getQueue().at(-1)).toMatchObject({
        type: "updateNote", noteId, body: { content: `正文，写在${noteId}`, contentFormat: "markdown", version: 0 },
      });
    }
    expect(unsentNotes()).toEqual([]);
    expect(server.syncNow).toHaveBeenCalledTimes(3);
  });

  it("DCC-007: 移入回收站的笔记不再补送，也不当成没送到的修改；恢复后打开，写过的字接着送出", async () => {
    // 断网时移入回收站：先排在待发队列里
    await leaveUnsent("n2", "第二篇");
    enqueue({ type: "updateNote", noteId: "n2", url: "/notes/n2", method: "PUT", body: { isTrashed: 1 } });
    expect(unsentNotes()).toEqual([]);
    clearQueue();

    // 正在补送时移入回收站，服务器不再让进房间
    await leaveUnsent("n1", "正文");
    socket.answering = false;
    socket.log = [];
    const delivery = deliverUnsentCollab(alice);
    await until(() => expect(socket.log).toEqual(["join n1"]));
    discardNoteQueueItems(["n1"]);
    say("error", { noteId: "n1", code: "forbidden", error: "Forbidden" });
    await delivery;
    expect(unsentNotes()).toEqual([]);
    expect(getQueue()).toEqual([]);

    socket.answering = true;
    openNote("n1");
    await until(() => expect(roomText("n1")).toBe("正文，离线写的"));
  });

  it("DCC-003: 连不上服务器或文件夹还锁着时，未送出的协同修改原样留着", async () => {
    await leaveUnsent("n1", "正文");
    for (const reason of [new TypeError("Failed to fetch"), { status: 401 }, { status: 503 }, { status: 403, code: "FOLDER_UNLOCK_REQUIRED" }]) {
      server.getNoteSlim.mockRejectedValueOnce(reason);
      await deliverUnsentCollab(alice);
      expect(unsentNotes()).toEqual(["n1"]);
      expect(getQueue()).toEqual([]);
    }
    await deliverUnsentCollab(alice);
    expect(roomText("n1")).toBe("正文，离线写的");
  });

  it("服务器一直拒绝时重连越来越慢，不会每秒重来", async () => {
    room("n1", "正文");
    const { provider, text } = openNote("n1");
    await until(() => expect(provider.getStatus()).toBe("synced"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    socket.refuse = "forbidden";
    socket.log = [];
    text.insert(2, "，写不进去");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(socket.log.length).toBeGreaterThan(2);
    expect(socket.log.length).toBeLessThan(9);
    socket.refuse = null;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(roomText("n1")).toBe("正文，写不进去");
  });

  it("服务器写回正文时告诉页面新的版本号，别的笔记的不算", async () => {
    room("n1", "正文");
    const { provider } = openNote("n1");
    await until(() => expect(provider.getStatus()).toBe("synced"));
    expect(provider.followsNotes()).toBe(true);
    const persisted = vi.fn();
    provider.on("persisted", persisted);
    say("y:persisted", { noteId: "other", version: 9 });
    say("y:persisted", { noteId: "n1", version: 4, updatedAt: "2026-12-24 01:02:03" });
    expect(persisted.mock.calls).toEqual([[{ version: 4, updatedAt: "2026-12-24 01:02:03" }]]);
  });
});
