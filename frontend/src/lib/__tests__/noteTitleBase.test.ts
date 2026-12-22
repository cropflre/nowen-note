// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { installNoteSyncSafety } from "@/lib/noteSyncSafety";
import { installNoteUpdateSerialQueue } from "@/lib/noteUpdateSerialQueue";
import { enqueue, getQueue } from "@/lib/offlineQueue";
import type { Note } from "@/types";

const NOTE_ID = "note-title-base";
const SAFETY_KEY = "__NOWEN_NOTE_SYNC_SAFETY_V1__";
const QUEUE_KEY = "__NOWEN_NOTE_UPDATE_SERIAL_QUEUE_V1__";
const { getNote, updateNote } = api;
type NoteEdit = Partial<Note> & { baseTitle?: string };

/** 只保留版本检查的最小服务端：标题没被别处动过的只改标题请求会放行，其余旧版本号一律 409。 */
function installServer() {
  const server = {
    id: NOTE_ID, userId: "user-1", notebookId: "notebook-1", title: "未命名 Markdown",
    content: "", contentText: "", contentFormat: "markdown", version: 1,
    createdAt: "2026-12-22T00:00:00.000Z", updatedAt: "2026-12-22T00:00:00.000Z",
  };
  const requests: Array<Record<string, unknown>> = [];
  const bodyWrittenBack = (content: string) => Object.assign(server, { content, contentText: content, version: server.version + 1 });
  const save = async (_id: string, data: NoteEdit) => {
    requests.push(data);
    const untouchedTitle = data.content === undefined && data.baseTitle === server.title;
    if (data.version !== server.version && !untouchedTitle) {
      throw Object.assign(new Error("conflict"), { status: 409, code: "VERSION_CONFLICT", currentVersion: server.version });
    }
    if (data.content !== undefined) Object.assign(server, { content: data.content, contentText: data.contentText });
    Object.assign(server, { title: data.title, version: server.version + 1 });
    const response = { ...server };
    // 每次标题存完，协同正文又往前写回一次。
    bodyWrittenBack(`${server.content}字`);
    return response;
  };
  Object.assign(api, { getNote: vi.fn(async () => ({ ...server })), updateNote: vi.fn(save) });
  return { server, requests, bodyWrittenBack };
}

function uninstall() {
  const installed = window as unknown as Record<string, (() => void) | undefined>;
  installed[QUEUE_KEY]?.();
  installed[SAFETY_KEY]?.();
  Object.assign(api, { getNote, updateNote });
}

beforeEach(() => {
  uninstall();
  localStorage.clear();
});
afterEach(uninstall);

const titleEdit = (title: string, baseTitle: string): NoteEdit => ({ title, baseTitle, version: 1, contentFormat: "markdown" });

describe("title base of edits that have not reached the server", () => {
  it("DCC-004: quick successive title edits all land while the body keeps being written back", async () => {
    const { server, requests, bodyWrittenBack } = installServer();
    bodyWrittenBack("正文");
    installNoteSyncSafety();
    installNoteUpdateSerialQueue();

    // 第一次在路上时又改了两次：后两次合并成一次发送，中间的标题从没到过服务器。
    const results = await Promise.all([
      api.updateNote(NOTE_ID, titleEdit("剩余", "未命名 Markdown")),
      api.updateNote(NOTE_ID, titleEdit("剩余开发", "剩余")),
      api.updateNote(NOTE_ID, titleEdit("剩余开发任务", "剩余开发")),
    ]);

    expect(requests.map(({ title, baseTitle }) => ({ title, baseTitle }))).toEqual([
      { title: "剩余", baseTitle: "未命名 Markdown" },
      { title: "剩余开发任务", baseTitle: "剩余" },
    ]);
    expect(server.title).toBe("剩余开发任务");
    for (const result of results) expect(result).not.toHaveProperty("__syncPending");
    expect(getQueue()).toHaveLength(0);
  });

  it("DCC-004: a merged save that includes a body never claims an unknown title base", async () => {
    const { requests } = installServer();
    installNoteSyncSafety();
    installNoteUpdateSerialQueue();

    await Promise.all([
      api.updateNote(NOTE_ID, titleEdit("第一版", "未命名 Markdown")),
      api.updateNote(NOTE_ID, { title: "第二版", content: "整篇正文", contentText: "整篇正文", contentFormat: "markdown", version: 1 }),
      api.updateNote(NOTE_ID, titleEdit("第三版", "第二版")),
    ]);

    expect(requests[1]).toMatchObject({ title: "第三版", content: "整篇正文" });
    expect(requests[1]).not.toHaveProperty("baseTitle");
  });

  it("DCC-004: a title edit sent while the previous one is still queued replaces it", async () => {
    const { server, bodyWrittenBack } = installServer();
    // 第一次保存碰上网络抖动：请求层把它放进离线队列，返回没有版本推进的乐观结果。
    vi.mocked(api.updateNote).mockImplementationOnce(async (noteId, data) => {
      enqueue({ type: "updateNote", noteId, url: `/notes/${noteId}`, method: "PUT", body: { ...data } });
      return { ...data, id: noteId } as Note;
    });
    installNoteSyncSafety();
    await api.getNote(NOTE_ID);
    bodyWrittenBack("正文");

    await expect(api.updateNote(NOTE_ID, titleEdit("剩余", "未命名 Markdown"))).resolves.toMatchObject({ __syncPending: true });
    expect(getQueue()).toHaveLength(1);
    expect(server.title).toBe("未命名 Markdown");

    // 队列还没重发，用户接着改标题：眼前的「剩余」从没到过服务器。
    const saved = await api.updateNote(NOTE_ID, titleEdit("剩余开发任务", "剩余"));

    expect(saved).not.toHaveProperty("__syncPending");
    expect(server.title).toBe("剩余开发任务");
    // 旧标题已被取代，不能留在队列里等着重放成冲突。
    expect(getQueue()).toHaveLength(0);
    expect(localStorage.getItem("nowen-note-sync-conflicts:v1")).toBeNull();
  });

  it("DCC-004: offline title edits keep the title the server still has", () => {
    const queueTitle = (title: string, baseTitle: string) => enqueue({
      type: "updateNote", noteId: NOTE_ID, url: `/notes/${NOTE_ID}`, method: "PUT", body: { ...titleEdit(title, baseTitle) },
    });
    queueTitle("剩余", "未命名 Markdown");
    queueTitle("剩余开发任务", "剩余");

    expect(getQueue()).toEqual([
      expect.objectContaining({ body: expect.objectContaining({ title: "剩余开发任务", baseTitle: "未命名 Markdown" }) }),
    ]);
  });
});
