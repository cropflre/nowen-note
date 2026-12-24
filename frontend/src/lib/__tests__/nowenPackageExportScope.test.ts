import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({ active: false, save: vi.fn() }));
vi.mock("@/lib/androidFileActions", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/androidFileActions")>(),
  canUseAndroidFiles: () => phone.active,
  saveServerAndroidFile: phone.save,
}));

import { api, setCurrentWorkspace } from "@/lib/api";
import { AndroidSaveError } from "@/lib/androidFileActions";
import {
  installRoundTripPermissionExportBridge, resolveRoundTripPermissionExport, roundTripPermissionExportTestUtils, subscribeRoundTripPermissionExports,
} from "@/lib/roundTripPermissionExport";

type Options = NonNullable<Parameters<typeof api.downloadNowenPackage>[0]>;
type Step = Parameters<NonNullable<Options["onProgress"]>>[0];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const stats = { notes: 49, attachments: 27, warnings: 0 };
const calls: Array<{ url: string; init?: RequestInit }> = [];
let questions: string[] = [];
let stop = () => {};

/** 服务端打包任务：第一次查询还在打包，第二次已经打好。 */
function serveJobs() {
  let polls = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith("/nowen-package/jobs")) return json({ jobId: "j1" }, 202);
    if (url.endsWith("/jobs/j1")) return json(polls++ ? { phase: "ready", percent: 100, current: 49, total: 49, stats } : { phase: "packing", percent: 50, current: 24, total: 49 });
    if (/jobs\/j1\/download$|import-batches\/package\?/.test(url)) return new Response("PK", { headers: { "Content-Disposition": "attachment; filename=\"all.nowen.zip\"" } });
    return json({ error: "Not Found" }, 404);
  });
}
const jobBody = () => JSON.parse(String(calls.find((call) => call.url.endsWith("/nowen-package/jobs"))?.init?.body));
const answerPermissions = (include: boolean) => {
  stop = subscribeRoundTripPermissionExports((items) => {
    for (const item of items) { questions.push(item.workspaceId); queueMicrotask(() => resolveRoundTripPermissionExport(item.id, include)); }
  });
};

beforeAll(() => installRoundTripPermissionExportBridge());
beforeEach(() => {
  calls.length = 0; questions = []; phone.active = false; phone.save.mockReset();
  localStorage.clear();
  roundTripPermissionExportTestUtils.reset();
  serveJobs();
});
afterEach(() => { stop(); setCurrentWorkspace("personal"); vi.restoreAllMocks(); });

describe("Nowen 数据包的导出范围与进度", () => {
  it("DCC-008: 在数据管理里选了个人空间，就不会导出侧栏当前打开的工作区", async () => {
    setCurrentWorkspace("team-open-in-sidebar");
    answerPermissions(false);
    await api.downloadNowenPackage({ workspaceId: "personal", onProgress: () => undefined });
    expect(jobBody().workspaceId).toBeUndefined();
    expect(questions).toEqual([]);
  });

  it("DCC-008: 在数据管理里选了工作区，侧栏停在个人空间时导出的仍是所选工作区", async () => {
    answerPermissions(false);
    const steps: Step[] = [];
    await api.downloadNowenPackage({ workspaceId: "chosen", onProgress: (step) => steps.push(step) });
    expect(questions).toEqual(["chosen"]);
    expect(jobBody().workspaceId).toBe("chosen");
    // 打包过程要有实时进度，不能停在开头的 2%。
    expect(steps).toContainEqual({ phase: "packing", percent: 43, current: 24, total: 49 });
    expect(steps.at(-1)).toMatchObject({ phase: "done", percent: 100, stats });
  });

  it("要求带成员与权限时用专用接口，仍是所选工作区", async () => {
    answerPermissions(true);
    const result = await api.downloadNowenPackage({ workspaceId: "chosen", onProgress: () => undefined });
    expect(calls.map((call) => new URL(call.url, "http://localhost").search)).toEqual(["?workspaceId=chosen&includePermissions=true"]);
    expect(result).toMatchObject({ filename: "all.nowen.zip" });
  });

  it("手机上打好后直接存到本机，页面不下载包内容，取消保存不算完成", async () => {
    phone.active = true;
    phone.save.mockImplementation(async ({ onProgress }: { onProgress?: (loaded: number, total: number) => void }) => { onProgress?.(50, 100); return true; });
    const steps: Step[] = [];
    await expect(api.downloadNowenPackage({ workspaceId: "personal", onProgress: (step) => steps.push(step) })).resolves.toEqual({ saved: true });
    expect(phone.save.mock.calls[0][0].url).toMatch(/\/export\/nowen-package\/jobs\/j1\/download$/);
    expect(calls.some((call) => call.url.endsWith("/download"))).toBe(false);
    expect(steps).toContainEqual({ phase: "downloading", percent: 94, loadedBytes: 50, totalBytes: 100 });
    expect(steps.at(-1)).toMatchObject({ phase: "done", stats });

    serveJobs();
    steps.length = 0;
    phone.save.mockResolvedValue(false);
    await expect(api.downloadNowenPackage({ workspaceId: "personal", onProgress: (step) => steps.push(step) })).resolves.toEqual({ saved: false });
    expect(steps.some((step) => step.phase === "done")).toBe(false);
  });

  it("手机上没存成功时把原因抛给页面，不当作导出完成", async () => {
    phone.active = true;
    phone.save.mockRejectedValue(new AndroidSaveError("手机存储空间不足", "NO_SPACE"));
    await expect(api.downloadNowenPackage({ workspaceId: "personal", onProgress: () => undefined })).rejects.toThrow("手机存储空间不足");
  });
});
