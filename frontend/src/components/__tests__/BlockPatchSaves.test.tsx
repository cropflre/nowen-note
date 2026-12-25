// @vitest-environment jsdom
import { act, useLayoutEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";
import type { NoteEditorHandle, NoteEditorUpdatePayload } from "@/components/editors/types";

const cache = vi.hoisted(() => ({ cacheNoteContent: vi.fn<[unknown, unknown], Promise<void>>(async () => {}) }));
vi.mock("@/lib/syncEngine", () => cache);

import { useBlockPatchSaves } from "../editors/useBlockPatchSaves";
import { BlockPatchRequestError, type BlockPatchResult } from "@/lib/blockPatchApi";
import { loadDraft } from "@/lib/draftStorage";
import { forgetSeenBodies, isPageBody } from "@/lib/noteBody";
import { saveNoteInOrder, startNoteSaves, stopNoteSaves } from "@/lib/noteSaves";
import { enqueue, getQueue } from "@/lib/offlineQueue";
import { clearOfflineNoteSnapshot, markOfflineNoteSnapshot } from "@/lib/offlineRead";

type Actions = NonNullable<Parameters<typeof useBlockPatchSaves>[0]["actionsRef"]["current"]>;

const ID = "note-1";

const makeNote = (content: string, version = 1): Note => ({
  id: ID, userId: "owner", notebookId: "book", workspaceId: null,
  title: "标题", content, contentText: content, contentFormat: "markdown",
  version, tags: [], isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0,
  trashedAt: null, sortOrder: 0, createdAt: "", updatedAt: "",
} as unknown as Note);

const refusal = (status: number, code?: string) => Object.assign(new BlockPatchRequestError("refused"), { status, code });

describe("大文档只送改动的几块", () => {
  let root: Root;
  let shown: Note;
  let open: boolean;
  let save: (update: NoteEditorUpdatePayload) => void;
  let discard: () => void;
  /** 编辑器拆下来时交出还没保存的最后几个字。 */
  let lastWords: NoteEditorUpdatePayload | null;
  let requests: Array<{ content: string; version: number; operationId: string; confirm: (version?: number, content?: string) => Promise<void>; refuse: (error: unknown) => Promise<void> }>;
  const actions = {
    updateActiveNote: vi.fn<[Partial<Note>], void>((patch) => {
      shown = { ...shown, ...patch };
      if (open) root.render(<Editor note={shown} />);
    }),
    updateNoteInList: vi.fn(), updateNoteTab: vi.fn(), setSyncStatus: vi.fn(), setLastSynced: vi.fn(),
  };
  const acknowledgeSave = vi.fn();
  /** 编辑区的普通保存。 */
  const saveWhole = vi.fn<[NoteEditorUpdatePayload], void>();
  /** 保存队列把整篇送给服务器。 */
  const sendWhole = vi.fn<[string, Partial<Note>, number], Promise<Note>>();

  /** 服务器收到几块改动，正文变成 `content`。 */
  const patchTo = (content: string) => (noteId: string, request: { expectedNoteVersion: number; operationId: string }) =>
    new Promise<BlockPatchResult>((resolve, reject) => {
      requests.push({
        content,
        version: request.expectedNoteVersion,
        operationId: request.operationId,
        confirm: (version = request.expectedNoteVersion + 1, stored = content) => act(async () => resolve({
          noteId, title: "标题", content: stored, contentText: stored, contentFormat: "markdown", notebookId: "book", version, updatedAt: "后来",
        } as BlockPatchResult)),
        refuse: (error) => act(async () => reject(error)),
      });
    });
  const plan = vi.fn((saved: string, next: string) => (saved === next ? null : patchTo(next)));

  function LastWords() {
    useLayoutEffect(() => () => { if (lastWords) save(lastWords); }, []);
    return null;
  }

  function Editor({ note }: { note: Note }) {
    const editorRef = useRef<NoteEditorHandle | null>({ flushSave() {}, acknowledgeSave });
    const actionsRef = useRef(actions as unknown as Actions);
    ({ save, discard } = useBlockPatchSaves({ note, enabled: true, onUpdate: saveWhole, editorRef, actionsRef, plan }));
    return <LastWords />;
  }

  const show = (note: Note) => act(async () => { open = true; shown = note; root.render(<Editor note={note} />); });
  const write = (content: string, title = "标题", generation = 1) =>
    act(async () => save({ content, contentText: content, title, _noteId: ID, _saveGeneration: generation }));
  const rename = (title: string) => act(async () => save({ title, _noteId: ID }));
  const leave = () => act(async () => { open = false; root.render(null); });
  const wholeSaves = () => saveWhole.mock.calls.map(([update]) => ({ title: update.title, content: update.content }));
  const sentWhole = () => sendWhole.mock.calls.map(([, payload, version]) => ({ title: payload.title, content: payload.content, version }));
  const statuses = () => actions.setSyncStatus.mock.calls.map(([status]) => status);

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    forgetSeenBodies();
    requests = [];
    lastWords = null;
    for (const mock of [...Object.values(actions), acknowledgeSave, plan, cache.cacheNoteContent]) mock.mockClear();
    saveWhole.mockReset();
    sendWhole.mockReset().mockImplementation(async (_noteId, payload, version) => ({ ...makeNote("甲"), ...payload, version: version + 1 }));
    startNoteSaves(sendWhole);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    root = createRoot(document.createElement("div"));
    await show(makeNote("甲"));
  });

  afterEach(async () => {
    await leave();
    await act(async () => root.unmount());
    stopNoteSaves();
    vi.restoreAllMocks();
  });

  it("DCC-011: 确认以后先让编辑器认出自己写的正文，再更新页面、列表和离线缓存", async () => {
    await write("甲乙", "标题", 7);
    expect(requests).toMatchObject([{ content: "甲乙", version: 1 }]);
    expect(statuses()).toEqual(["saving"]);
    expect(loadDraft(ID)).toMatchObject({ content: "甲乙", baseVersion: 1 });

    await requests[0].confirm();
    expect(acknowledgeSave).toHaveBeenCalledWith({ noteId: ID, version: 2, content: "甲乙", saveGeneration: 7, preserveLocalEditor: false });
    expect(actions.updateActiveNote).toHaveBeenCalledWith({
      id: ID, title: "标题", content: "甲乙", contentText: "甲乙", contentFormat: "markdown", notebookId: "book", version: 2, updatedAt: "后来",
    });
    expect(acknowledgeSave.mock.invocationCallOrder[0]).toBeLessThan(actions.updateActiveNote.mock.invocationCallOrder[0]);
    expect(actions.updateNoteInList).toHaveBeenCalledWith(expect.objectContaining({ id: ID, contentText: "甲乙", version: 2 }));
    expect(statuses()).toEqual(["saving", "saved"]);
    await vi.waitFor(() => expect(cache.cacheNoteContent).toHaveBeenCalledWith(expect.objectContaining({ id: ID, content: "甲乙", version: 2 }), expect.any(String)));
    expect(saveWhole).not.toHaveBeenCalled();
  });

  it("DCC-003: 几块改动没存成，不管什么原因都改存整篇", async () => {
    const reasons = [
      refusal(409, "VERSION_CONFLICT"), refusal(409, "BLOCK_HASH_CONFLICT"), refusal(401), refusal(404), refusal(500),
      Object.assign(new Error("Failed to connect"), { code: "ConnectException" }),
    ];
    for (const [index, reason] of reasons.entries()) {
      const text = `甲${index}`;
      await write(text);
      await requests[index].refuse(reason);
      expect(sentWhole()[index]).toEqual({ title: "标题", content: text, version: index + 1 });
      expect(shown).toMatchObject({ content: text, version: index + 2 });
    }
    expect(sendWhole).toHaveBeenCalledTimes(reasons.length);
    expect(saveWhole).not.toHaveBeenCalled();
    expect(statuses()).not.toContain("error");
  });

  it("DCC-003: 整篇也没存成，交给编辑区照普通保存处理，后来写的字一起带上", async () => {
    sendWhole.mockRejectedValueOnce(Object.assign(new Error("refused"), { status: 413 }));
    await write("甲乙");
    await write("甲乙丙");
    await requests[0].refuse(refusal(413));
    expect(wholeSaves()).toEqual([{ title: "标题", content: "甲乙丙" }]);
  });

  it("DCC-002: 没收到回音就用同一个编号再问一次，不会写成两份", async () => {
    await write("甲乙");
    await requests[0].refuse(new TypeError("Failed to fetch"));
    expect(requests).toHaveLength(2);
    expect(requests[1].operationId).toBe(requests[0].operationId);
    await requests[1].confirm();
    expect(statuses()).toEqual(["saving", "saved"]);

    await write("甲乙丙");
    await requests[2].refuse(new TypeError("Failed to fetch"));
    await requests[3].refuse(new TypeError("Failed to fetch"));
    expect(requests).toHaveLength(4);
    expect(sentWhole()).toEqual([{ title: "标题", content: "甲乙丙", version: 2 }]);
  });

  it("DCC-002: 没收到回音的内容记成本页写过的，之后不会被当成别人的修改", async () => {
    await write("甲乙");
    expect(isPageBody(ID, "甲乙")).toBe(true);
  });

  it("DCC-002: 前一次还没送完时写的字，确认后接着送，并从确认过的正文算起", async () => {
    await write("甲乙");
    await write("甲乙丙", "标题", 2);
    await write("甲乙丙丁", "标题", 3);
    expect(requests).toHaveLength(1);
    expect(loadDraft(ID)).toMatchObject({ content: "甲乙丙丁" });

    await requests[0].confirm(2, "甲乙#");
    expect(plan).toHaveBeenLastCalledWith("甲乙#", "甲乙丙丁");
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ content: "甲乙丙丁", version: 2 });
    await requests[1].confirm();
    expect(statuses()).toEqual(["saving", "saved", "saving", "saved"]);
    expect(saveWhole).not.toHaveBeenCalled();
  });

  it("DCC-002: 前一次还没送完时先写字再改标题，写的字不会丢", async () => {
    await write("甲乙");
    await write("甲乙丙");
    await rename("新标题");
    await requests[0].confirm();
    expect(wholeSaves()).toEqual([{ title: "新标题", content: "甲乙丙" }]);
  });

  it("DCC-002: 前一次还没送完就离开，后来写的字马上交出去，旧的没送成也不再单独送", async () => {
    // 与编辑区的普通保存相同，进的是同一个队。
    saveWhole.mockImplementation(({ title, content }) => { void saveNoteInOrder(ID, 1, { title, content }); });
    await write("甲乙");
    await write("甲乙丙");
    await leave();
    expect(wholeSaves()).toEqual([{ title: "标题", content: "甲乙丙" }]);

    await requests[0].refuse(refusal(500));
    expect(sentWhole()).toEqual([{ title: "标题", content: "甲乙丙", version: 1 }]);
    expect(saveWhole).toHaveBeenCalledTimes(1);
  });

  it("DCC-002: 编辑器换个位置重新装上时，从已经送出的那份正文接着写", async () => {
    await write("甲乙");
    await leave();
    expect(actions.updateActiveNote.mock.calls).toEqual([[{ id: ID, content: "甲乙", contentText: "甲乙" }]]);
  });

  it("DCC-002: 离开时编辑器交出的最后几个字改存整篇", async () => {
    lastWords = { content: "甲乙", contentText: "甲乙", title: "标题", _noteId: ID, _saveGeneration: 1 };
    await leave();
    expect(wholeSaves()).toEqual([{ title: "标题", content: "甲乙" }]);
    expect(requests).toHaveLength(0);
  });

  it("DCC-003: 离开以后才知道没送成，内容改存整篇", async () => {
    await write("甲乙");
    await leave();
    expect(sendWhole).not.toHaveBeenCalled();
    await requests[0].refuse(refusal(409, "VERSION_CONFLICT"));
    expect(sentWhole()).toEqual([{ title: "标题", content: "甲乙", version: 1 }]);
    expect(actions.updateNoteInList).toHaveBeenCalledWith(expect.objectContaining({ id: ID, version: 2 }));
  });

  it("DCC-004: 离开以后才存好，只更新列表和标签页，不动当前页面", async () => {
    await write("甲乙");
    await leave();
    actions.setSyncStatus.mockClear();
    actions.updateActiveNote.mockClear();
    await requests[0].confirm();
    expect(actions.updateNoteInList).toHaveBeenCalledWith(expect.objectContaining({ id: ID, version: 2 }));
    expect(actions.updateNoteTab).toHaveBeenCalledTimes(1);
    expect(actions.updateActiveNote).not.toHaveBeenCalled();
    expect(acknowledgeSave).not.toHaveBeenCalled();
    expect(actions.setSyncStatus).not.toHaveBeenCalled();
    expect(saveWhole).not.toHaveBeenCalled();
  });

  it("DCC-004: 恢复旧版本以后，还在等的字不再送，在路上的那份不写回页面", async () => {
    await write("甲乙");
    await write("甲乙丙");
    discard();
    await show(makeNote("旧版本", 9));
    actions.updateActiveNote.mockClear();
    await write("旧版本续");
    await requests[0].confirm();

    expect(actions.updateActiveNote).not.toHaveBeenCalled();
    expect(plan).toHaveBeenLastCalledWith("旧版本", "旧版本续");
    expect(requests.map(({ content }) => content)).toEqual(["甲乙", "旧版本续"]);
    expect(saveWhole).not.toHaveBeenCalled();
  });

  it("DCC-004: 打开的是本机副本、还没和服务器核对过时，不只送几块", async () => {
    markOfflineNoteSnapshot(makeNote("甲"));
    await write("甲乙");
    clearOfflineNoteSnapshot(ID);
    expect(requests).toHaveLength(0);
    expect(sentWhole()).toEqual([{ title: "标题", content: "甲乙", version: 1 }]);
  });

  it("DCC-004: 更早的正文还在待发队列里时，服务器没有底稿，不只送几块", async () => {
    enqueue({ type: "updateNote", noteId: ID, url: `/notes/${ID}`, method: "PUT", body: { title: "标题", content: "甲早", contentText: "甲早", contentFormat: "markdown", version: 1 } });
    expect(getQueue()).toHaveLength(1);
    await write("甲早晚");
    expect(requests).toHaveLength(0);
    expect(sentWhole()).toEqual([{ title: "标题", content: "甲早晚", version: 1 }]);
  });

  it("DCC-005: 和整篇保存排同一个队，接在它推进到的版本后面", async () => {
    let finish!: (note: Note) => void;
    sendWhole.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const whole = saveNoteInOrder(ID, 1, { title: "标题", content: "甲前", contentText: "甲前" });
    await write("甲前后");
    expect(requests).toHaveLength(0);

    await act(async () => { finish(makeNote("甲前", 4)); });
    expect(requests).toMatchObject([{ content: "甲前后", version: 4 }]);
    await requests[0].confirm();
    await expect(whole).resolves.toMatchObject({ version: 5 });
  });

  it("并进整篇保存以后只存在本机，不说已经保存", async () => {
    let finish!: (note: Note) => void;
    sendWhole.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const whole = saveNoteInOrder(ID, 1, { title: "标题", content: "甲前", contentText: "甲前" });
    await write("甲前后");
    const later = saveNoteInOrder(ID, 1, { title: "新标题" });
    sendWhole.mockResolvedValueOnce({ ...makeNote("甲前后", 4), title: "新标题", __syncPending: true } as Note);
    await act(async () => { finish(makeNote("甲前", 4)); await Promise.all([whole, later]); });

    expect(requests).toHaveLength(0);
    expect(sendWhole).toHaveBeenLastCalledWith(ID, expect.objectContaining({ title: "新标题", content: "甲前后" }), 4);
    expect(statuses()).toEqual(["saving", "queued"]);
    expect(loadDraft(ID)).toMatchObject({ content: "甲前后" });
  });

  it("DCC-006: 存好之前换了账号，确认的正文只算原来账号的离线内容", async () => {
    const token = (userId: string) => `x.${btoa(JSON.stringify({ userId }))}.x`;
    localStorage.setItem("nowen-token", token("alice"));
    await write("甲乙");
    localStorage.setItem("nowen-token", token("bob"));
    await requests[0].confirm();
    await vi.waitFor(() => expect(cache.cacheNoteContent).toHaveBeenCalledTimes(1));
    expect(cache.cacheNoteContent.mock.calls[0][1]).toEqual(expect.stringMatching(/:alice$/));
  });

  it("附件的临时地址换成长期地址再送，存进去的不会过期", async () => {
    await write("甲 ![图](/api/attachments/0b7a2ff4-a312-4bec-9e84-590060cb4193?sig=abc&exp=1)");
    expect(requests).toMatchObject([{ content: "甲 ![图](/api/attachments/0b7a2ff4-a312-4bec-9e84-590060cb4193)" }]);

    await requests[0].confirm();
    await write("甲 ![图](blob:http://localhost/3f0c)");
    expect(requests).toHaveLength(1);
    expect(wholeSaves()).toEqual([{ title: "标题", content: "甲 ![图](blob:http://localhost/3f0c)" }]);
  });

  it("改了标题、换了笔记或看不出改了哪几块时存整篇", async () => {
    await write("甲乙", "新标题");
    await act(async () => save({ content: "别的", contentText: "别的", title: "标题", _noteId: "note-2" }));
    plan.mockReturnValueOnce(null);
    await write("甲丙");
    expect(requests).toHaveLength(0);
    expect(wholeSaves()).toEqual([
      { title: "新标题", content: "甲乙" },
      { title: "标题", content: "别的" },
      { title: "标题", content: "甲丙" },
    ]);
  });
});
