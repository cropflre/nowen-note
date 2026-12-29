import { expect, it, vi } from "vitest";
import { importLocalFile, localFileScope } from "../importLocalFile";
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
