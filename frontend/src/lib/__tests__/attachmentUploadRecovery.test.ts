import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { resetAttachmentAccessStateForTests } from "@/lib/noteAttachmentAccessBridge";
import { ATTACHMENT_UPLOAD_MIN_TIMEOUT_MS } from "@/lib/uploadRequest";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  Reflect.deleteProperty(window, "Capacitor");
  resetAttachmentAccessStateForTests();
});

const loginToken = (userId: string, step = "first") =>
  `h.${btoa(JSON.stringify({ jti: `session-${userId}`, userId, tver: 1, step }))}.s`;
function signIn(userId: string, step?: string) {
  localStorage.setItem("nowen-token", loginToken(userId, step));
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const sentUploadId = (init?: RequestInit) => String((init?.body as FormData).get("uploadId"));
const authorization = (init?: RequestInit) => new Headers(init?.headers).get("Authorization");

describe("attachment upload response recovery", () => {
  it.each(["network", "server", "invalid-json"])("recovers a persisted upload after %s failure without uploading twice (DCC-003)", async (failure) => {
    localStorage.setItem("nowen-server-url", "https://notes.example");
    localStorage.setItem("nowen-token", "test-token");
    let uploadId = "";
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        uploadId = String((init.body as FormData).get("uploadId"));
        if (failure === "network") throw new TypeError("Failed to fetch");
        return new Response(failure === "server" ? '{"error":"response failed"}' : "broken response", { status: failure === "server" ? 500 : 201 });
      }
      return new Response(JSON.stringify({ id: uploadId, url: `/api/attachments/${uploadId}`, filename: "中文.pdf", size: 3, mimeType: "application/pdf", category: "file" }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const result = await api.attachments.upload("note-1", new File(["pdf"], "中文.pdf", { type: "application/pdf" }));
    expect(uploadId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.id).toBe(uploadId);
    expect(result.url).toBe(`/api/attachments/${uploadId}`);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe(`/api/attachments/upload-result/${uploadId}?noteId=note-1`);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it.each([401, 403, 413])("does not recover a rejected HTTP %s upload", async (status) => {
    const fetchMock = vi.fn(async () => new Response('{"error":"rejected"}', { status }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.attachments.upload("note-1", new File(["pdf"], "a.pdf"))).rejects.toMatchObject({ status });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("recovers a persisted upload after its request deadline", async () => {
    vi.useFakeTimers();
    let uploadId = "";
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        uploadId = String((init.body as FormData).get("uploadId"));
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }
      return Promise.resolve(new Response(JSON.stringify({ id: uploadId, url: `/api/attachments/${uploadId}` })));
    });
    vi.stubGlobal("fetch", fetchMock);
    const result = api.attachments.upload("note-1", new File(["pdf"], "a.pdf"));
    await vi.advanceTimersByTimeAsync(ATTACHMENT_UPLOAD_MIN_TIMEOUT_MS + 1);
    expect((await result).id).toBe(uploadId);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("preserves the original error when recovery is unavailable on an old server", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("connection lost")).mockResolvedValueOnce(new Response("Not found", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.attachments.upload("note-1", new File(["pdf"], "a.pdf"))).rejects.toThrow("connection lost");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not recover into a changed server or account (DCC-006)", async () => {
    localStorage.setItem("nowen-token", "old-token");
    const fetchMock = vi.fn(async () => {
      localStorage.setItem("nowen-token", "new-token");
      throw new TypeError("connection lost");
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.attachments.upload("note-1", new File(["pdf"], "a.pdf"))).rejects.toThrow("connection lost");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a recovery response for a different upload", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new TypeError("connection lost")).mockResolvedValueOnce(new Response(JSON.stringify({
      id: "different-upload", url: "/api/attachments/different-upload",
    }))));
    await expect(api.attachments.upload("note-1", new File(["pdf"], "a.pdf"))).rejects.toThrow("connection lost");
  });

  it("ignores recovery arriving after the account changes", async () => {
    localStorage.setItem("nowen-token", "old-token");
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("connection lost")).mockImplementationOnce(async () => {
      const uploadId = String((fetchMock.mock.calls[0][1].body as FormData).get("uploadId"));
      localStorage.setItem("nowen-token", "new-token");
      return new Response(JSON.stringify({ id: uploadId, url: `/api/attachments/${uploadId}` }));
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.attachments.upload("note-1", new File(["pdf"], "a.pdf"))).rejects.toThrow("connection lost");
  });

  it("renews an expired login and sends the same file once more", async () => {
    signIn("alice", "expired");
    localStorage.setItem("nowen-refresh-token", "refresh-alice");
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/auth/refresh")) return json({ token: loginToken("alice", "renewed") });
      if (authorization(init) !== `Bearer ${loginToken("alice", "renewed")}`) return json({ error: "expired" }, 401);
      const uploadId = sentUploadId(init);
      return json({ id: uploadId, url: `/api/attachments/${uploadId}` }, 201);
    });
    vi.stubGlobal("fetch", fetchMock);
    const uploaded = await api.attachments.upload("note-1", new File(["pdf"], "a.pdf"));
    const posts = fetchMock.mock.calls.filter(([url, init]) => init?.method === "POST" && !url.endsWith("/auth/refresh"));
    expect(posts).toHaveLength(2);
    expect(new Set(posts.map(([, init]) => sentUploadId(init)))).toEqual(new Set([uploaded.id]));
  });

  it("DCC-003: asks for the earlier result before sending the same file again", async () => {
    signIn("alice");
    let saved = "", reachable = false;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") { saved = sentUploadId(init); throw new TypeError("connection lost"); }
      if (!reachable) throw new TypeError("connection lost");
      return json({ id: saved, url: `/api/attachments/${saved}` });
    });
    vi.stubGlobal("fetch", fetchMock);
    const file = new File(["pdf"], "a.pdf");
    await expect(api.attachments.upload("note-1", file)).rejects.toThrow("connection lost");
    reachable = true;
    expect((await api.attachments.upload("note-1", file)).id).toBe(saved);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("DCC-003: sends the file again under the same id when the server never got it", async () => {
    signIn("alice");
    let reachable = false;
    const ids: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return reachable ? json({ error: "not found" }, 404) : Promise.reject(new TypeError("offline"));
      ids.push(sentUploadId(init));
      if (!reachable) throw new TypeError("offline");
      return json({ id: ids[0], url: `/api/attachments/${ids[0]}` }, 201);
    }));
    const file = new File(["pdf"], "a.pdf");
    await expect(api.attachments.upload("note-1", file)).rejects.toThrow("offline");
    reachable = true;
    expect((await api.attachments.upload("note-1", file)).id).toBe(ids[0]);
    expect(ids).toEqual([ids[0], ids[0]]);
  });

  it("DCC-003: takes the finished upload when the server says the id is already used", async () => {
    signIn("alice");
    let asked = 0, uploadId = "";
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const again = uploadId === sentUploadId(init);
        uploadId = sentUploadId(init);
        return again ? json({ error: "used", code: "UPLOAD_ID_CONFLICT" }, 409) : json({ error: "busy" }, 503);
      }
      asked += 1;
      // 前两次询问时第一次上传还没落盘，第三次才查得到。
      return asked < 3 ? json({ error: "not found" }, 404) : json({ id: uploadId, url: `/api/attachments/${uploadId}` });
    }));
    const file = new File(["pdf"], "a.pdf");
    await expect(api.attachments.upload("note-1", file)).rejects.toMatchObject({ status: 503 });
    expect((await api.attachments.upload("note-1", file)).id).toBe(uploadId);
  });

  it("uses a new id when the earlier upload is no longer available", async () => {
    signIn("alice");
    const ids: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return json({ error: "not found" }, 404);
      ids.push(sentUploadId(init));
      if (ids.length === 1) return json({ error: "busy" }, 503);
      return ids[ids.length - 1] === ids[0] ? json({ error: "used", code: "UPLOAD_ID_CONFLICT" }, 409)
        : json({ id: ids[ids.length - 1], url: `/api/attachments/${ids[ids.length - 1]}` }, 201);
    }));
    const file = new File(["pdf"], "a.pdf");
    await expect(api.attachments.upload("note-1", file)).rejects.toMatchObject({ status: 503 });
    const uploaded = await api.attachments.upload("note-1", file);
    expect(ids).toHaveLength(3);
    expect(uploaded.id).toBe(ids[2]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("DCC-003: never uses an earlier upload that was stored incompletely", async () => {
    signIn("alice");
    const stored = new Map<string, number>();
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== "POST") {
        const id = /upload-result\/([^?]+)/.exec(url)![1];
        return json({ id, url: `/api/attachments/${id}`, size: stored.get(id) });
      }
      const id = sentUploadId(init);
      if (stored.has(id)) return json({ error: "used", code: "UPLOAD_ID_CONFLICT" }, 409);
      stored.set(id, stored.size === 0 ? 1 : 3);
      if (stored.size === 1) throw new TypeError("connection lost");
      return json({ id, url: `/api/attachments/${id}`, size: 3 }, 201);
    }));
    const file = new File(["pdf"], "a.pdf");
    await expect(api.attachments.upload("note-1", file)).rejects.toThrow("connection lost");
    const uploaded = await api.attachments.upload("note-1", file);
    expect(stored.get(uploaded.id)).toBe(3);
  });

  it("DCC-006: another account or another note never reuses an earlier upload of the same file", async () => {
    signIn("alice");
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== "POST") { calls.push(`GET ${url}`); throw new TypeError("offline"); }
      calls.push(`POST ${sentUploadId(init)}`);
      if (calls.length === 1) throw new TypeError("offline");
      return json({ id: sentUploadId(init), url: `/api/attachments/${sentUploadId(init)}` }, 201);
    }));
    const file = new File(["pdf"], "a.pdf");
    await expect(api.attachments.upload("note-1", file)).rejects.toThrow("offline");
    const first = calls[0].slice(5);
    calls.length = 1;
    expect((await api.attachments.upload("note-2", file)).id).not.toBe(first);
    signIn("bob");
    expect((await api.attachments.upload("note-1", file)).id).not.toBe(first);
    expect(calls.filter((call) => call.startsWith("GET"))).toEqual([]);
  });

  it("stops when it is canceled, and a later attempt does not leave a second copy", async () => {
    signIn("alice");
    let saved = "", stopped = false;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return json({ id: saved, url: `/api/attachments/${saved}` });
      saved = sentUploadId(init);
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => { stopped = true; reject(new DOMException("aborted", "AbortError")); });
      });
    }));
    const file = new File(["pdf"], "a.pdf"), controller = new AbortController();
    const first = api.attachments.upload("note-1", file, { signal: controller.signal });
    controller.abort();
    await expect(first).rejects.toMatchObject({ code: "UPLOAD_ABORTED" });
    expect(stopped).toBe(true);
    expect((await api.attachments.upload("note-1", file)).id).toBe(saved);
  });

  it("does not query a new server for the old upload", async () => {
    Object.assign(window, { Capacitor: { isNativePlatform: () => true } });
    localStorage.setItem("nowen-server-url", "https://old.example");
    const fetchMock = vi.fn(async () => {
      localStorage.setItem("nowen-server-url", "https://new.example");
      throw new TypeError("connection lost");
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.attachments.upload("note-1", new File(["pdf"], "a.pdf"))).rejects.toThrow("connection lost");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
