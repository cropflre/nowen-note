import { expect, it, vi } from "vitest";
import { importLocalFile, localFileScope, resetLocalImportIdempotencyForTests, runIdempotentLocalImport } from "../importLocalFile";
import { api } from "../api";

const session = vi.hoisted(() => ({ account: "A", workspace: "team", server: "local" }));
vi.mock("../api", () => ({
  api: { files: { upload: vi.fn() } },
  getCurrentWorkspace: () => session.workspace,
  getServerUrl: () => session.server,
}));
vi.mock("../offlineScope", () => ({ getOfflineQueueStorageKey: () => session.account }));

it("DCC-006: 切换账号、工作区或服务器后不投递、不重放独立窗口的导入", async () => {
  const source = { name: "会议.PDF", bytes: new Uint8Array([1, 2, 3]).buffer };
  const scope = localFileScope();
  for (const key of ["account", "workspace", "server"] as const) {
    const saved = session[key];
    session[key] = "changed";
    await expect(importLocalFile(source, scope)).rejects.toThrow();
    session[key] = saved;
  }
  const upload = vi.mocked(api.files.upload);
  expect(upload).not.toHaveBeenCalled();
  upload.mockImplementationOnce(async () => {
    session.account = "B";
    return {} as Awaited<ReturnType<typeof api.files.upload>>;
  });
  await expect(importLocalFile(source, scope)).rejects.toThrow();
  expect(upload).toHaveBeenCalledOnce();
  const [file, opts] = upload.mock.calls[0];
  expect([file.name, file.type, file.size, opts?.workspaceId]).toEqual(["会议.PDF", "application/pdf", 3, "team"]);
});

it("D08: 同一次请求 requestId 幂等去重，失败后允许重试，切换作用域立即拦截", async () => {
  resetLocalImportIdempotencyForTests();
  session.account = "A";
  session.workspace = "team";
  session.server = "local";
  const scope = localFileScope();

  let runs = 0;
  const exec = async () => {
    runs += 1;
    return true;
  };
  const [r1, r2] = await Promise.all([
    runIdempotentLocalImport("req-abc", scope, exec),
    runIdempotentLocalImport("req-abc", scope, exec),
  ]);
  expect(r1).toBe(true);
  expect(r2).toBe(true);
  expect(runs).toBe(1);

  // 已完成的 requestId 重试不再二次执行
  expect(await runIdempotentLocalImport("req-abc", scope, exec)).toBe(true);
  expect(runs).toBe(1);

  // 失败后不锁死 requestId，允许再次重试
  const failed = await runIdempotentLocalImport("req-retry", scope, async () => false);
  expect(failed).toBe(false);
  expect(await runIdempotentLocalImport("req-retry", scope, exec)).toBe(true);
  expect(runs).toBe(2);

  // 切换账号后同 scope 不再执行
  session.account = "B";
  expect(await runIdempotentLocalImport("req-other", scope, exec)).toBe(false);
  expect(runs).toBe(2);
});
