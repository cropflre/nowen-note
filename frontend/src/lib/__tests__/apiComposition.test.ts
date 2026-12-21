// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { api as implementation, confirmedTaskApi, withSudo } from "../api.impl";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("API 入口与平台适配", () => {
  it("对外入口共享平台替换的方法，桌面小窗仍持有原始待办请求", () => {
    expect(api).toBe(implementation);
    const original = confirmedTaskApi.getTasks;
    const local = vi.spyOn(api, "getTasks");
    expect(implementation.getTasks).toBe(local);
    expect(confirmedTaskApi.getTasks).toBe(original);
    expect(confirmedTaskApi.getTasks).not.toBe(local);
  });

  it("脑图附件从当前文件接口读取，沿用脑图的工作区", async () => {
    const list = vi.spyOn(api.files, "list").mockRejectedValueOnce(new Error("offline"));
    await expect(api.mindMapFiles.list({ workspaceId: "team" }, { page: 2 })).rejects.toThrow("offline");
    expect(list).toHaveBeenCalledWith({ page: 2, workspaceId: "team" });
  });

  it("敏感操作在旧凭据失效后通过当前接口重新验证一次", async () => {
    const issue = vi.spyOn(api, "requestSudoToken").mockResolvedValue({ sudoToken: "new", expiresIn: 300 });
    const action = vi.fn<[string], Promise<string>>()
      .mockRejectedValueOnce(Object.assign(new Error("expired"), { code: "SUDO_INVALID" }))
      .mockResolvedValueOnce("done");
    expect(await withSudo(action, () => "fixture", "old")).toEqual({ result: "done", sudoToken: "new" });
    expect(issue).toHaveBeenCalledTimes(1);
    expect(action.mock.calls).toEqual([["old"], ["new"]]);
  });
});
