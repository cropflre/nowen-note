import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";
import fixture from "./fixtures/envelope-v1.json";
import v2 from "./fixtures/envelope-v2.json";
import { ENCRYPTED_NOTE_FORMAT } from "../noteDocument";
import { saveEncryptedNoteCiphertext } from "../saveNote";
import { pendingEncryptedNote } from "../pendingNote";
const mocks = vi.hoisted(() => ({ save: vi.fn(), read: vi.fn(), queue: [] as unknown[], scope: "account-a", persist: true }));
vi.mock("../../api", () => ({ api: { updateNoteConfirmed: mocks.save } }));
vi.mock("../../serverNote", () => ({ getServerNote: mocks.read }));
vi.mock("../../offlineQueue", () => ({
  getOfflineQueueStorageKey: () => mocks.scope,
  getQueue: () => mocks.queue,
  isBuiltOn: () => false,
  isOwnEdit: (item: { writer?: string }) => item.writer !== "another tab",
  enqueue: (item: unknown) => { if (mocks.persist) mocks.queue.push(item); },
  discardResolvedQueueItems: (item: unknown) => { mocks.queue = mocks.queue.filter((entry) => entry !== item); },
}));
const note = { id: "note-id", notebookId: "book", userId: "owner", title: "Visible title", content: JSON.stringify(fixture.envelope), contentFormat: ENCRYPTED_NOTE_FORMAT, contentText: "", version: 1 } as Note;
beforeEach(() => {
  mocks.save.mockReset(); mocks.queue = []; mocks.scope = "account-a"; mocks.persist = true;
  mocks.read.mockReset().mockRejectedValue(new Error("offline"));
});
describe("encrypted offline and conflict saves", () => {
  it("reloads the latest pending encrypted entry rather than an earlier conflict snapshot", () => {
    mocks.queue.push(
      { type: "updateNote", noteId: note.id, conflict: true, body: { ...note, title: "Older draft" } },
      { type: "updateNote", noteId: note.id, body: { ...note, title: "Latest draft", version: 2 } },
    );
    expect(pendingEncryptedNote(note.id)?.title).toBe("Latest draft");
    expect(pendingEncryptedNote(note.id)?.version).toBe(2);
  });
  it("a later pending save cannot bypass an earlier encrypted conflict", async () => {
    mocks.queue.push(
      { type: "updateNote", noteId: note.id, conflict: true, body: { ...note } },
      { type: "updateNote", noteId: note.id, body: { ...note, version: 2 } },
    );
    await expect(saveEncryptedNoteCiphertext(note, note.content, new AbortController().signal)).rejects.toThrow("Resolve encrypted conflict");
    expect(mocks.save).not.toHaveBeenCalled(); expect(mocks.queue).toHaveLength(2);
  });
  it("uses confirmed saves without ordinary plaintext conflict rebasing", async () => {
    mocks.save.mockResolvedValue({ ...note, version: 2 });
    const result = await saveEncryptedNoteCiphertext(note, note.content, new AbortController().signal);
    expect(result.version).toBe(2); expect(mocks.queue).toHaveLength(0);
    expect(mocks.save).toHaveBeenCalledWith(note.id, { content: note.content, contentText: "", contentFormat: ENCRYPTED_NOTE_FORMAT, version: 1 });
  });
  it("persists and reloads v2 ciphertext in the same scoped queue", async () => {
    const current = { ...note, contentFormat: "encrypted-note-v2", content: JSON.stringify(v2.envelope) };
    mocks.save.mockRejectedValue(new TypeError("Network failed"));
    const saved = await saveEncryptedNoteCiphertext(current, current.content, new AbortController().signal);
    expect(saved.__offlineQueued).toBe(true); expect(pendingEncryptedNote(note.id)?.content).toBe(current.content);
    expect(pendingEncryptedNote(note.id)?.contentFormat).toBe("encrypted-note-v2");
    expect(JSON.stringify(mocks.queue)).not.toContain(v2.passphrase);
  });
  it.each([{ id: "wrong" }, { content: "Plaintext" }, { contentFormat: "markdown" }, { contentText: "Private preview" }, { version: 1 }])("invalid acknowledgement %j does not discard pending ciphertext", async (patch) => {
    mocks.queue.push({ id: "old", type: "updateNote", noteId: note.id, body: { content: note.content, contentFormat: ENCRYPTED_NOTE_FORMAT } });
    mocks.save.mockResolvedValue({ ...note, version: 2, ...patch });
    await expect(saveEncryptedNoteCiphertext(note, note.content, new AbortController().signal)).rejects.toThrow("acknowledgement mismatch");
    expect(mocks.queue).toHaveLength(1);
  });
  it("persists only ciphertext on a network failure and reloads it without the detail cache", async () => {
    mocks.save.mockRejectedValue(new TypeError("Failed to fetch"));
    const result = await saveEncryptedNoteCiphertext(note, note.content, new AbortController().signal);
    expect(result.__offlineQueued).toBe(true);
    // 送去的只有改过的内容：带上目录或锁定状态，服务器会当成移动、改锁定而拒绝，也会改回别处后来的标题和置顶。
    expect(mocks.queue).toEqual([expect.objectContaining({
      body: { content: note.content, contentText: "", contentFormat: ENCRYPTED_NOTE_FORMAT, version: 1 },
    })]);
    expect(pendingEncryptedNote(note.id)).toMatchObject({ content: note.content, contentText: "", notebookId: "book", userId: "owner", version: 1 });
    expect(JSON.stringify(mocks.queue)).not.toContain(fixture.passphrase);
    expect(JSON.stringify(mocks.queue)).not.toContain(fixture.plaintext);
  });
  it("rejects quota/persistence failure without pretending the draft was saved", async () => {
    mocks.persist = false; mocks.save.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(saveEncryptedNoteCiphertext(note, note.content, new AbortController().signal)).rejects.toThrow("not persisted");
  });
  it("clears an older offline ciphertext after a newer online save is acknowledged", async () => {
    mocks.queue.push({ id: "old", type: "updateNote", noteId: note.id, body: { content: note.content, contentFormat: ENCRYPTED_NOTE_FORMAT } });
    mocks.save.mockResolvedValue({ ...note, version: 2 });
    await saveEncryptedNoteCiphertext(note, note.content, new AbortController().signal);
    expect(mocks.queue).toHaveLength(0); expect(pendingEncryptedNote(note.id)).toBeNull();
  });
  it("a save acknowledged after auto-lock clears stale ciphertext without reviving plaintext", async () => {
    mocks.queue.push({ id: "old", type: "updateNote", noteId: note.id, body: { content: note.content, contentFormat: ENCRYPTED_NOTE_FORMAT } });
    const controller = new AbortController();
    mocks.save.mockImplementation(async () => { controller.abort("auto-lock"); return { ...note, version: 2 }; });
    expect((await saveEncryptedNoteCiphertext(note, note.content, controller.signal)).version).toBe(2);
    expect(mocks.queue).toHaveLength(0);
  });
  it("keeps queued encrypted conflicts until explicit resolution", async () => {
    mocks.queue.push({ type: "updateNote", noteId: note.id, conflict: true, body: { content: note.content, contentFormat: ENCRYPTED_NOTE_FORMAT } });
    await expect(saveEncryptedNoteCiphertext(note, note.content, new AbortController().signal)).rejects.toThrow("Resolve encrypted conflict");
    expect(mocks.save).not.toHaveBeenCalled(); expect(mocks.queue).toHaveLength(1);
  });
  it.each([400, 401, 403, 409, 500])("does not enqueue or overwrite after HTTP %s", async (status) => {
    mocks.save.mockRejectedValue(Object.assign(new Error("Rejected"), { status }));
    await expect(saveEncryptedNoteCiphertext(note, note.content, new AbortController().signal)).rejects.toThrow();
    expect(mocks.queue).toHaveLength(0);
  });
  it("DCC-004: 排队的那次保存已经送到、只是版本号变了，接着写直接往下存，不会一直报保存失败", async () => {
    const edited = JSON.stringify(fixture.envelope, null, 1);
    mocks.save.mockRejectedValueOnce(Object.assign(new Error("Conflict"), { status: 409 })).mockResolvedValueOnce({ ...note, content: edited, version: 6 });
    mocks.read.mockResolvedValue({ ...note, version: 5 });
    expect((await saveEncryptedNoteCiphertext(note, edited, new AbortController().signal)).version).toBe(6);
    expect(mocks.save).toHaveBeenLastCalledWith(note.id, expect.objectContaining({ content: edited, version: 5 }));
  });
  it("DCC-003: 断网时改过的标题跟着下一次保存送到，不随排队的那条一起清掉", async () => {
    mocks.queue.push({ id: "old", type: "updateNote", noteId: note.id, body: { title: "断网时改的标题", content: note.content, contentText: "", contentFormat: ENCRYPTED_NOTE_FORMAT, version: 1 } });
    mocks.save.mockResolvedValue({ ...note, title: "断网时改的标题", version: 2 });
    await saveEncryptedNoteCiphertext(note, note.content, new AbortController().signal);
    expect(mocks.save).toHaveBeenCalledWith(note.id, expect.objectContaining({ title: "断网时改的标题", version: 1 }));
    expect(mocks.queue).toEqual([]);
  });
  it("DCC-004: 服务器上已经是别人写的密文，不会换个版本号去盖掉", async () => {
    mocks.save.mockRejectedValue(Object.assign(new Error("Conflict"), { status: 409 }));
    mocks.read.mockResolvedValue({ ...note, content: JSON.stringify(fixture.envelope, null, 1), version: 5 });
    await expect(saveEncryptedNoteCiphertext(note, note.content, new AbortController().signal)).rejects.toThrow("Conflict");
    expect(mocks.save).toHaveBeenCalledTimes(1); expect(mocks.queue).toHaveLength(0);
  });
  it("DCC-004: 另一个标签页的密文冲突不挡住本页保存，也不会被本页清掉", async () => {
    mocks.queue.push({ id: "theirs", type: "updateNote", noteId: note.id, conflict: true, writer: "another tab", body: { ...note, title: "Theirs" } });
    mocks.queue.push({ id: "mine", type: "updateNote", noteId: note.id, body: { ...note, title: "Mine" } });
    mocks.queue.push({ id: "later", type: "updateNote", noteId: note.id, writer: "another tab", body: { ...note, title: "Theirs again" } });
    expect(pendingEncryptedNote(note.id)?.title).toBe("Mine");
    mocks.save.mockResolvedValue({ ...note, version: 2 });
    await saveEncryptedNoteCiphertext(note, note.content, new AbortController().signal);
    expect(mocks.queue).toEqual([expect.objectContaining({ id: "theirs" }), expect.objectContaining({ id: "later" })]);
  });
  it.each(["account-change", "abort"])("refuses offline persistence after %s", async (kind) => {
    const controller = new AbortController();
    mocks.save.mockImplementation(async () => { if (kind === "account-change") mocks.scope = "account-b"; else controller.abort(); throw new TypeError("Network failed"); });
    await expect(saveEncryptedNoteCiphertext(note, note.content, controller.signal)).rejects.toThrow();
    expect(mocks.queue).toHaveLength(0);
  });
});
