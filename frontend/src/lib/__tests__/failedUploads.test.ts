import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import {
  describeUploadFailure,
  dropFailedUpload,
  getFailedUploads,
  keepFailedUpload,
  resumeFailedUploads,
  retryFailedUpload,
  uploadFailureMessage,
  type InsertionSpot,
  type UploadedContent,
} from "../failedUploads";
import { enqueue, clearQueue } from "../offlineQueue";
import { toast } from "../toast";
import { UploadRequestError } from "../uploadRequest";

const unreachable = () => new UploadRequestError("网络连接失败", { code: "NETWORK_ERROR" });
const refused = (status: number, serverCode?: string) =>
  new UploadRequestError("被拒绝", { code: status === 413 ? "ATTACHMENT_TOO_LARGE" : "HTTP_ERROR", status, retryable: false, serverCode, maxSizeBytes: status === 413 ? 5 * 1024 * 1024 : undefined });
const file = (name: string) => new File([name], name);
const uploaded = (name: string): UploadedContent[] => [{ kind: "file", url: `/api/attachments/${name}`, filename: name, size: 1 }];

function signIn(userId: string) {
  localStorage.setItem("nowen-token", `h.${btoa(JSON.stringify({ userId }))}.s`);
}

/** 正文里的一个位置；`open` 改成 false 相当于切到了别的笔记。 */
function spot(open = true) {
  const state = {
    open,
    inserted: [] as string[],
    released: false,
    available: () => state.open,
    insert: vi.fn(async (contents: UploadedContent[]) => {
      if (!state.open) return false;
      state.inserted.push(...contents.map((content) => content.kind === "video" ? content.video.filename : content.filename));
      return true;
    }),
    release: () => { state.released = true; },
  };
  return state satisfies InsertionSpot & Record<string, unknown>;
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const reasons = (noteId = "note-1") => getFailedUploads(noteId).map((item) => item.reason);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  signIn("alice");
});
afterEach(() => {
  signIn("alice");
  for (const noteId of ["note-1", "note-2"]) getFailedUploads(noteId).forEach((item) => dropFailedUpload(item.id));
  clearQueue();
  vi.useRealTimers();
});

describe("failed attachment uploads in the editors", () => {
  it("DCC-003: keeps a failed upload and puts it into the note once the server answers", async () => {
    const place = spot();
    let reachable = false;
    const upload = vi.fn(async () => { if (!reachable) throw unreachable(); return uploaded("a.pdf"); });
    keepFailedUpload({ noteId: "note-1", files: [file("a.pdf")], error: unreachable(), upload, spot: place });
    expect(getFailedUploads("note-1")).toMatchObject([{ name: "a.pdf", reason: "unreachable", canRetry: true, uploading: false }]);
    expect(getFailedUploads("note-2")).toEqual([]);

    await wait(5_000);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(place.inserted).toEqual([]);
    reachable = true;
    await wait(15_000);
    expect(place.inserted).toEqual(["a.pdf"]);
    expect(place.released).toBe(true);
    expect(getFailedUploads("note-1")).toEqual([]);
  });

  it("waits longer after every failure, stops after five attempts and starts again after a reconnect", async () => {
    const place = spot();
    const at: number[] = [];
    let reachable = false;
    const started = Date.now();
    keepFailedUpload({
      noteId: "note-1", files: [file("a.pdf")], error: unreachable(), spot: place,
      upload: async () => { at.push(Math.round((Date.now() - started) / 1000)); if (!reachable) throw unreachable(); return uploaded("a.pdf"); },
    });
    await wait(60 * 60_000);
    expect(at).toEqual([5, 20, 65, 185, 485]);
    expect(reasons()).toEqual(["unreachable"]);

    reachable = true;
    resumeFailedUploads();
    await wait(0);
    expect(place.inserted).toEqual(["a.pdf"]);
  });

  it.each([
    ["too large", refused(413), { reason: "tooLarge", canRetry: false, limit: 5 * 1024 * 1024 }],
    ["blocked type", refused(415), { reason: "typeNotAllowed", canRetry: false }],
    ["encrypted note", refused(400, "ENCRYPTED_NOTE_ATTACHMENT_FORBIDDEN"), { reason: "encryptedNote", canRetry: false }],
    ["no permission", refused(403, "FORBIDDEN"), { reason: "forbidden", canRetry: true }],
    ["signed out", refused(401), { reason: "login", canRetry: true }],
    ["full disk", Object.assign(new Error("ENOSPC: no space left on device"), { code: "NO_SPACE" }), { reason: "noSpace", canRetry: true }],
    ["something else", refused(422), { reason: "other", canRetry: true, detail: "被拒绝" }],
  ])("never repeats a refused upload by itself: %s", async (_name, error, expected) => {
    const upload = vi.fn(async () => uploaded("a.pdf"));
    keepFailedUpload({ noteId: "note-1", files: [file("a.pdf")], error, upload, spot: spot() });
    expect(getFailedUploads("note-1")).toMatchObject([expected]);
    await wait(60 * 60_000);
    resumeFailedUploads();
    await wait(0);
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([408, 429, 500, 503])("repeats an upload the server could not handle just now: %s", async (status) => {
    const place = spot();
    keepFailedUpload({ noteId: "note-1", files: [file("a.pdf")], error: new UploadRequestError("忙", { code: "HTTP_ERROR", status }), upload: async () => uploaded("a.pdf"), spot: place });
    expect(reasons()).toEqual(["server"]);
    await wait(5_000);
    expect(place.inserted).toEqual(["a.pdf"]);
  });

  it("waits for a note that was created offline and is not on the server yet", async () => {
    const place = spot();
    enqueue({ type: "createNote", noteId: "note-1", url: "/notes", method: "POST", body: { id: "note-1", title: "新笔记" } });
    keepFailedUpload({ noteId: "note-1", files: [file("a.pdf")], error: refused(403, "FORBIDDEN"), upload: async () => uploaded("a.pdf"), spot: place });
    expect(reasons()).toEqual(["noteWaiting"]);
    clearQueue();
    await wait(5_000);
    expect(place.inserted).toEqual(["a.pdf"]);
  });

  it("does not try while the browser is offline, only after the connection is back", async () => {
    const place = spot();
    const upload = vi.fn(async () => uploaded("a.pdf"));
    keepFailedUpload({ noteId: "note-1", files: [file("a.pdf")], error: new UploadRequestError("离线", { code: "OFFLINE" }), upload, spot: place });
    expect(reasons()).toEqual(["offline"]);
    await wait(60 * 60_000);
    expect(upload).not.toHaveBeenCalled();
    resumeFailedUploads();
    await wait(0);
    expect(place.inserted).toEqual(["a.pdf"]);
  });

  it("DCC-006: never sends or shows another account's file", async () => {
    const place = spot();
    const upload = vi.fn(async () => uploaded("a.pdf"));
    keepFailedUpload({ noteId: "note-1", files: [file("a.pdf")], error: unreachable(), upload, spot: place });
    const [{ id }] = getFailedUploads("note-1");
    signIn("bob");
    expect(getFailedUploads("note-1")).toEqual([]);
    retryFailedUpload(id);
    await wait(60 * 60_000);
    expect(upload).not.toHaveBeenCalled();
    expect(place.inserted).toEqual([]);
    expect(place.released).toBe(true);
  });

  it("DCC-006: an upload that finishes after the account changed is not put into the note", async () => {
    const place = spot();
    let finish!: (contents: UploadedContent[]) => void;
    keepFailedUpload({ noteId: "note-1", files: [file("a.pdf")], error: unreachable(), upload: () => new Promise((resolve) => { finish = resolve; }), spot: place });
    await wait(5_000);
    signIn("bob");
    finish(uploaded("a.pdf"));
    await wait(0);
    expect(place.inserted).toEqual([]);
  });

  it("removing an item stops its upload and inserts nothing", async () => {
    const place = spot();
    let signal: AbortSignal | undefined;
    keepFailedUpload({
      noteId: "note-1", files: [file("a.zip")], error: unreachable(), spot: place,
      upload: (given) => { signal = given; return new Promise((_resolve, reject) => given.addEventListener("abort", () => reject(new UploadRequestError("取消", { code: "UPLOAD_ABORTED" })))); },
    });
    await wait(5_000);
    const [item] = getFailedUploads("note-1");
    expect(item.uploading).toBe(true);
    dropFailedUpload(item.id);
    expect(signal?.aborted).toBe(true);
    await wait(60 * 60_000);
    expect(getFailedUploads("note-1")).toEqual([]);
    expect(place.inserted).toEqual([]);
    expect(place.released).toBe(true);
  });

  it("keeps the file when another note was opened, and inserts it where the user asks after coming back", async () => {
    const left = spot(false), cursor = spot();
    const upload = vi.fn(async () => uploaded("a.pdf"));
    keepFailedUpload({ noteId: "note-1", files: [file("a.pdf")], error: unreachable(), upload, spot: left });
    await wait(60 * 60_000);
    expect(upload).not.toHaveBeenCalled();

    const [{ id }] = getFailedUploads("note-1");
    retryFailedUpload(id, () => cursor);
    await wait(0);
    expect(cursor.inserted).toEqual(["a.pdf"]);
    expect(getFailedUploads("note-1")).toEqual([]);
  });

  it("an uploaded file that could not be inserted is not uploaded a second time", async () => {
    const left = spot(false), cursor = spot();
    const upload = vi.fn(async () => uploaded("other.pdf"));
    keepFailedUpload({ noteId: "note-1", files: [file("a.pdf")], contents: uploaded("a.pdf"), upload, spot: left });
    expect(getFailedUploads("note-1")).toMatchObject([{ reason: "notInserted", canRetry: true }]);
    await wait(60 * 60_000);
    const [{ id }] = getFailedUploads("note-1");
    retryFailedUpload(id, () => cursor);
    await wait(0);
    expect(cursor.inserted).toEqual(["a.pdf"]);
    expect(upload).not.toHaveBeenCalled();
  });

  it("says where the file is when its note is no longer open", async () => {
    await i18n.changeLanguage("zh-CN");
    const info = vi.spyOn(toast, "info");
    const keep = (name: string, open: boolean, outcome: { error?: unknown; contents?: UploadedContent[] }) =>
      keepFailedUpload({ noteId: "note-1", files: [file(name)], upload: async () => uploaded(name), spot: spot(open), ...outcome });
    keep("在眼前.pdf", true, { error: unreachable() });
    expect(info).not.toHaveBeenCalled();
    keep("a.pdf", false, { error: unreachable() });
    keep("b.pdf", false, { contents: uploaded("b.pdf") });
    expect(info.mock.calls.map(([message]) => message)).toEqual([
      "“a.pdf”没有传上去，留在原来的笔记里，回到那篇笔记可以重试",
      "“b.pdf”已上传。回到原来的笔记就能放进正文",
    ]);
    // 不在眼前的不会自动重传，列表里也不能这么说。
    expect(getFailedUploads("note-1").map((item) => item.automatic)).toEqual([true, false, false]);
    info.mockRestore();
  });

  it("shows the original message of any other error and waits for the user", async () => {
    await i18n.changeLanguage("zh-CN");
    const place = spot();
    const upload = vi.fn(async () => uploaded("a.mov"));
    const error = new Error("请选择照片或实况照片视频");
    expect(uploadFailureMessage(error, "note-1")).toBe("请选择照片或实况照片视频");
    expect(uploadFailureMessage(refused(413), "note-1")).toBe("文件没有传上去：文件超过服务器允许的大小（上限 5 MB）");
    keepFailedUpload({ noteId: "note-1", files: [file("a.mov")], error, upload, spot: place });
    const [failed] = getFailedUploads("note-1");
    expect(failed).toMatchObject({ reason: "other", automatic: false, canRetry: true });
    expect(describeUploadFailure(failed)).toBe("请选择照片或实况照片视频");
    await wait(60 * 60_000);
    resumeFailedUploads();
    await wait(0);
    expect(upload).not.toHaveBeenCalled();
    retryFailedUpload(failed.id);
    await wait(0);
    expect(place.inserted).toEqual(["a.mov"]);
  });

  it("a note switched during the retry keeps the uploaded file for later", async () => {
    const place = spot();
    let finish!: (contents: UploadedContent[]) => void;
    keepFailedUpload({ noteId: "note-1", files: [file("a.pdf")], error: unreachable(), upload: () => new Promise((resolve) => { finish = resolve; }), spot: place });
    await wait(5_000);
    place.open = false;
    finish(uploaded("a.pdf"));
    await wait(0);
    expect(reasons()).toEqual(["notInserted"]);
  });

  it("sends several files one after another in the order they were added", async () => {
    const place = spot();
    let active = 0, most = 0;
    for (const name of ["1.pdf", "2.pdf", "3.pdf"]) {
      keepFailedUpload({
        noteId: "note-1", files: [file(name)], error: unreachable(), spot: place,
        upload: async () => {
          active += 1; most = Math.max(most, active);
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          active -= 1;
          return uploaded(name);
        },
      });
    }
    await wait(10_000);
    expect(most).toBe(1);
    expect(place.inserted).toEqual(["1.pdf", "2.pdf", "3.pdf"]);
  });

  it("names a photo selection after its first file and counts the rest", () => {
    keepFailedUpload({ noteId: "note-1", files: [file("1.jpg"), file("2.jpg")], error: unreachable(), upload: async () => [], spot: spot() });
    expect(getFailedUploads("note-1")).toMatchObject([{ name: "1.jpg", count: 2 }]);
  });
});
