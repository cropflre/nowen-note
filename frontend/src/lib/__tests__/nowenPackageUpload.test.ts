import { afterEach, describe, expect, it, vi } from "vitest";
import { stageNowenPackage } from "../nowenPackageUpload";
import {
  installRoundTripImportReviewBridge,
  resolveRoundTripImportReview,
  roundTripImportReviewTestUtils,
  submitRoundTripPackage,
  subscribeRoundTripImportReviews,
  type RoundTripImportReviewRequest,
} from "../roundTripImportReview";
import { api, setCurrentWorkspace } from "../api";

const sameBytes = (a: Uint8Array | undefined, b: Uint8Array) => Boolean(a) && Buffer.from(a!).equals(Buffer.from(b));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json" },
});

async function bytesOf(blob: Blob): Promise<Uint8Array> {
  if (typeof (blob as { arrayBuffer?: unknown }).arrayBuffer === "function") return new Uint8Array(await blob.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

/** 比 4MiB 分片大一点的数据包：至少分两片上传。 */
function packageFile(): { file: File; content: Uint8Array } {
  const content = new Uint8Array(4 * 1024 * 1024 + 4096).map((_, index) => index % 251);
  return { file: new File([content], "team.nowen.zip", { type: "application/zip" }), content };
}

interface FakeServerOptions {
  /** 第几次分片写入后让响应丢失（服务端已写入）。 */
  dropResponseOfChunk?: number;
  /** 丢失响应后，第一次查询上传进度也失败。 */
  failStatusOnce?: boolean;
  /** 正式导入任务失败。 */
  failFormalImport?: boolean;
}

function fakeServer(options: FakeServerOptions = {}) {
  const uploads = new Map<string, { size: number; data: Uint8Array; offset: number }>();
  const jobBodies: Array<import("../nowenPackageUpload").StagedNowenPackageJobParams & { uploadId: string }> = [];
  const deleted: string[] = [];
  let creates = 0;
  let chunkWrites = 0;
  let statusFailures = options.failStatusOnce ? 1 : 0;
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method || "GET";
    const path = url.slice(url.indexOf("/settings/import-batches/package") + "/settings/import-batches/package".length);
    if (method === "POST" && path === "/uploads") {
      creates += 1;
      const body = JSON.parse(String(init?.body));
      const uploadId = `upload-${creates}`;
      uploads.set(uploadId, { size: body.size, data: new Uint8Array(body.size), offset: 0 });
      return json({ uploadId, size: body.size, offset: 0, complete: false, chunkBytes: 4 * 1024 * 1024 }, 201);
    }
    const chunk = path.match(/^\/uploads\/([^/]+)\/chunks\?offset=(\d+)$/);
    if (method === "PUT" && chunk) {
      const upload = uploads.get(chunk[1])!;
      const offset = Number(chunk[2]);
      if (offset !== upload.offset) return json({ code: "NOWEN_PACKAGE_UPLOAD_OFFSET", offset: upload.offset }, 409);
      const bytes = await bytesOf(init?.body as Blob);
      upload.data.set(bytes, offset);
      upload.offset += bytes.length;
      chunkWrites += 1;
      if (chunkWrites === options.dropResponseOfChunk) throw new TypeError("Failed to fetch");
      return json({ uploadId: chunk[1], offset: upload.offset, complete: upload.offset === upload.size });
    }
    const status = path.match(/^\/uploads\/([^/?]+)$/);
    if (status && method === "GET") {
      if (statusFailures > 0) {
        statusFailures -= 1;
        throw new TypeError("Failed to fetch");
      }
      const upload = uploads.get(status[1]);
      if (!upload) return json({ code: "NOWEN_PACKAGE_UPLOAD_NOT_FOUND" }, 404);
      return json({ uploadId: status[1], offset: upload.offset, size: upload.size, complete: upload.offset === upload.size });
    }
    if (status && method === "DELETE") {
      deleted.push(status[1]);
      uploads.delete(status[1]);
      return json({ ok: true });
    }
    if (method === "POST" && path === "/jobs") {
      jobBodies.push(JSON.parse(String(init?.body)));
      return json({ jobId: `job-${jobBodies.length}`, phase: "parsing", percent: 5 }, 202);
    }
    if (method === "GET" && path.startsWith("/jobs/")) {
      const body = jobBodies[Number(path.split("-").pop()) - 1];
      if (options.failFormalImport && body && !body.dryRun) {
        return json({ phase: "error", percent: 40, result: { success: false, errors: ["附件写入失败"] } });
      }
      return json({
        phase: "done",
        percent: 100,
        result: { success: true, package: { counts: { notes: 1, attachments: 0 } }, importBatch: { id: "batch-1" } },
      });
    }
    return json({ error: `unexpected ${method} ${path}` }, 500);
  });
  return {
    fetchMock,
    uploads,
    jobBodies,
    deleted,
    get creates() { return creates; },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  roundTripImportReviewTestUtils.reset();
});

describe("Nowen 数据包分片上传", () => {
  it("DCC-003: 预演、切换策略与正式导入只上传一次数据包，之后都读服务端暂存", async () => {
    const server = fakeServer();
    const { file, content } = packageFile();
    const progress: Array<{ phase: string; percent: number; loadedBytes?: number }> = [];

    await submitRoundTripPackage(file, { dryRun: true, strategy: "copy", workspaceId: "workspace-1", onProgress: (p) => progress.push(p) });
    await submitRoundTripPackage(file, { dryRun: true, strategy: "merge", workspaceId: "workspace-1" });
    await submitRoundTripPackage(file, {
      dryRun: false,
      strategy: "copy",
      workspaceId: "workspace-1",
      applyPermissions: true,
      permissionMappings: { "source-a": "target-a" },
    });

    expect(server.creates).toBe(1);
    expect(sameBytes(server.uploads.get("upload-1")?.data, content)).toBe(true);
    expect(server.jobBodies.map((body) => [body.uploadId, body.dryRun, body.importMode])).toEqual([
      ["upload-1", true, "new-root"],
      ["upload-1", true, "merge"],
      ["upload-1", false, "new-root"],
    ]);
    expect(server.jobBodies[0]).toMatchObject({ workspaceId: "workspace-1", applyPermissions: false, permissionMappings: {} });
    expect(server.jobBodies[2]).toMatchObject({
      workspaceId: "workspace-1",
      applyPermissions: true,
      permissionMappings: { "source-a": "target-a" },
    });
    expect(progress.some((p) => p.phase === "uploading" && p.loadedBytes === file.size)).toBe(true);
    expect(Math.max(...progress.map((p) => p.percent))).toBeLessThanOrEqual(100);
  });

  it("DCC-003: 分片响应丢失、进度查询也失败时，按服务端确认的偏移续传，不重复追加", async () => {
    const server = fakeServer({ dropResponseOfChunk: 1, failStatusOnce: true });
    const { file, content } = packageFile();

    const uploadId = await stageNowenPackage(file, { retryDelayMs: 0 });

    expect(uploadId).toBe("upload-1");
    const upload = server.uploads.get("upload-1")!;
    expect(upload.offset).toBe(file.size);
    expect(sameBytes(upload.data, content)).toBe(true);
    // 再次暂存同一个文件直接复用，不再上传。
    expect(await stageNowenPackage(file, { retryDelayMs: 0 })).toBe("upload-1");
    expect(server.creates).toBe(1);
  });

  it("旧版服务端没有分片接口时退回整包上传，权限映射只随正式导入提交", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      calls.push({ url: String(input), init });
      if (String(input).includes("/package/uploads")) return json({ error: "Not Found" }, 404);
      return json({ success: true, importBatch: { id: "batch-1", undoAvailable: true } });
    });
    const { file } = packageFile();

    await submitRoundTripPackage(file, {
      dryRun: false,
      strategy: "copy",
      workspaceId: "workspace-1",
      applyPermissions: true,
      permissionMappings: { "source-a": "target-a" },
    });

    const legacy = calls.find((call) => /\/settings\/import-batches\/package\?/.test(call.url));
    expect(legacy?.url).toContain("workspaceId=workspace-1");
    const body = legacy?.init?.body as FormData;
    expect(body.get("file")).toBeInstanceOf(File);
    expect(body.get("applyPermissions")).toBe("true");
    expect(body.get("permissionMappings")).toBe(JSON.stringify({ "source-a": "target-a" }));
  });

  it("正式导入失败时报出服务端原因，并请服务端删掉用不上的暂存", async () => {
    const server = fakeServer({ failFormalImport: true });
    const { file } = packageFile();
    await submitRoundTripPackage(file, { dryRun: true, strategy: "copy" });

    await expect(submitRoundTripPackage(file, { dryRun: false, strategy: "copy" })).rejects.toThrow("附件写入失败");
    await vi.waitFor(() => expect(server.deleted).toEqual(["upload-1"]));
  });

  it("DCC-008: 导入预览针对数据管理里选的空间，而不是侧栏当前打开的空间", async () => {
    const server = fakeServer();
    installRoundTripImportReviewBridge();
    setCurrentWorkspace("team-open-in-sidebar");
    let pending: RoundTripImportReviewRequest | undefined;
    const unsubscribe = subscribeRoundTripImportReviews((requests) => { pending = requests[0]; });
    const reviewed: Array<[string | undefined, string | undefined]> = [];
    for (const chosen of ["personal", "chosen"]) {
      const { file } = packageFile();
      const preview = api.dryRunNowenPackage(file, { workspaceId: chosen });
      await vi.waitFor(() => expect(pending).toBeDefined());
      reviewed.push([server.jobBodies.at(-1)?.workspaceId, pending!.targetLabel]);
      resolveRoundTripImportReview(pending!.id, { accepted: false });
      await preview;
    }
    unsubscribe();
    setCurrentWorkspace("personal");
    expect(reviewed).toEqual([[undefined, "个人空间"], ["chosen", "所选工作区"]]);
  });

  it("用户在导入预览里放弃时，请服务端删掉这份暂存", async () => {
    const server = fakeServer();
    installRoundTripImportReviewBridge();
    const { file } = packageFile();
    let pending: RoundTripImportReviewRequest | undefined;
    const unsubscribe = subscribeRoundTripImportReviews((requests) => { pending = requests[0]; });

    const preview = api.dryRunNowenPackage(file);
    await vi.waitFor(() => expect(pending).toBeDefined());
    resolveRoundTripImportReview(pending!.id, { accepted: false });
    await preview;
    unsubscribe();

    await vi.waitFor(() => expect(server.deleted).toEqual(["upload-1"]));
  });
});
