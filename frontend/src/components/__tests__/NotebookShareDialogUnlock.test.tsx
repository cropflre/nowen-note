import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import NotebookShareDialog from "@/components/NotebookShareDialog";
import { rememberUnlockedFolder } from "@/lib/knowledgeTreePassword";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  getMe: vi.fn(),
  getNotebookShareLink: vi.fn(),
  getSummary: vi.fn(),
}));

vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/lib/api", () => ({
  api: { getMe: mocks.getMe, getNotebookShareLink: mocks.getNotebookShareLink },
  getBaseUrl: () => "/api",
  getCurrentWorkspace: () => "personal",
}));
vi.mock("@/lib/notebookPermissionManagementApi", () => ({
  notebookPermissionManagementApi: { getSummary: mocks.getSummary },
}));

const encode = (payload: object) => `h.${btoa(JSON.stringify(payload))}.s`;
const unlockTokenFor = (nodeId: string) => encode({ userId: "owner", nodeId });

/** 需要解锁的目录，从先到后；密码统一是 folder-secret。只替换网络层，接口封装和令牌存取都走真实代码。 */
let lockedFolders: Array<{ id: string; title: string }> = [];
let hiddenLockedAncestor = false;
let publishRequests: string[] = [];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function fakeServer(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const path = String(input);
  const unlocking = path.match(/^\/api\/knowledge-tree\/nodes\/(.+)\/unlock$/);
  if (unlocking) {
    const { password } = JSON.parse(String(init.body));
    if (password !== "folder-secret") return json({ error: "密码错误", code: "FOLDER_PASSWORD_INVALID" }, 403);
    return json({ success: true, isPasswordProtected: true, unlockToken: unlockTokenFor(decodeURIComponent(unlocking[1])) });
  }
  if (path === "/api/notebooks/folder-1/publication" && init.method === "PUT") {
    const tokens = new Headers(init.headers).get("X-Folder-Unlock-Tokens") || "";
    publishRequests.push(tokens);
    if (hiddenLockedAncestor) {
      return json({ error: "上级目录设有密码，你没有权限解锁，不能公开发布", code: "FOLDER_UNLOCK_REQUIRED" }, 403);
    }
    const folder = lockedFolders.find((item) => !tokens.split(",").includes(unlockTokenFor(item.id)));
    if (folder) return json({ error: "受密码保护的目录尚未解锁", code: "FOLDER_UNLOCK_REQUIRED", folder }, 403);
    return json({
      id: "publication-1", notebookId: "folder-1", ownerId: "owner", token: "public-token",
      accessMode: "link", permission: "read", allowDownload: 1, allowComment: 0, allowEdit: 0, allowReshare: 0,
      expiresAt: null, isActive: 1, createdAt: "2026-12-22 00:00:00", updatedAt: "2026-12-22 00:00:00",
    }, 201);
  }
  if (path === "/api/notebooks/folder-1/publication") return json(null);
  if (path === "/api/notebooks/folder-1/permission-overrides") return json({ direct: [], inheritsFromParent: null });
  throw new Error(`未预期的请求：${init.method || "GET"} ${path}`);
}

describe("公开发布带密码的目录", () => {
  let root: Root;

  const buttons = () => Array.from(document.body.querySelectorAll("button"));
  const button = (text: string) => buttons().find((item) => item.textContent?.trim() === text);
  const unlockDialog = () => document.body.querySelector("[aria-labelledby='folder-password-dialog-title']");
  const click = async (element?: Element | null) => {
    expect(element).toBeTruthy();
    await act(async () => { (element as HTMLElement).click(); });
  };
  const submitPassword = async (password: string) => {
    const input = unlockDialog()!.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, password);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("解锁"));
  };

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    lockedFolders = [{ id: "notebook:folder-1", title: "内部资料" }];
    hiddenLockedAncestor = false;
    publishRequests = [];
    sessionStorage.clear();
    localStorage.setItem("nowen-token", encode({ userId: "owner" }));
    vi.stubGlobal("fetch", vi.fn(fakeServer));
    mocks.getMe.mockResolvedValue({ id: "owner", username: "owner" });
    mocks.getNotebookShareLink.mockResolvedValue(null);
    mocks.getSummary.mockResolvedValue({ notebookId: "folder-1", workspaceId: null, ownerId: "owner", members: [] });

    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(<NotebookShareDialog notebook={{ id: "folder-1", name: "内部资料", workspaceId: null }} onClose={vi.fn()} />);
    });
    await click(buttons().find((item) => item.textContent?.includes("仅文档协作者可访问")));
  });

  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
    sessionStorage.clear();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("localizes scope, collaborator overview and permission settings while preserving folder names", async () => {
    await act(async () => { await i18n.changeLanguage("en"); });
    expect(document.body.textContent).toContain("Sharing scope");
    expect(document.body.textContent).toContain("Access via public link");
    expect(document.body.textContent).toContain("Join via link after signing in");
    expect(document.body.textContent).toContain("内部资料");
    await click(document.body.querySelector('button[aria-label="Back"]'));
    expect(document.body.textContent).toContain("Permissions management");
    expect(document.body.textContent).toContain("All collaborators");
    expect(document.body.textContent).toContain("Add collaborator");
    await click(buttons().find((item) => item.textContent?.includes("Permission settings")));
    expect(document.body.textContent).toContain("Folder-level permission inheritance");
    expect(document.body.textContent).toContain("Explicit permission rules");
    expect(document.body.textContent).not.toContain("权限配置");
    expect(publishRequests).toEqual([]);
  });

  it("没解锁时先要求输入目录密码，解锁后自动继续发布", async () => {
    await click(button("开启公开访问"));
    expect(unlockDialog()?.textContent).toContain("解锁“内部资料”");
    expect(unlockDialog()?.textContent).toContain("访客打开链接不需要这个密码");
    expect(mocks.toast.error).not.toHaveBeenCalled();

    await submitPassword("wrong");
    expect(unlockDialog()?.textContent).toContain("密码错误");
    expect(publishRequests).toEqual([""]);

    await submitPassword("folder-secret");
    expect(publishRequests).toEqual(["", unlockTokenFor("notebook:folder-1")]);
    expect(unlockDialog()).toBeNull();
    expect(mocks.toast.success).toHaveBeenCalledWith("公开访问设置已保存");
    expect(button("关闭公开访问")).toBeTruthy();
  });

  it("本次会话已经解锁时直接发布，不再要求密码", async () => {
    rememberUnlockedFolder("notebook:folder-1", unlockTokenFor("notebook:folder-1"));
    await click(button("开启公开访问"));
    expect(publishRequests).toEqual([unlockTokenFor("notebook:folder-1")]);
    expect(unlockDialog()).toBeNull();
    expect(mocks.toast.success).toHaveBeenCalledWith("公开访问设置已保存");
  });

  it("上级目录也带密码时逐个解锁", async () => {
    lockedFolders = [{ id: "notebook:outer", title: "上级目录" }, { id: "notebook:folder-1", title: "内部资料" }];
    await click(button("开启公开访问"));
    expect(unlockDialog()?.textContent).toContain("解锁“上级目录”");
    await submitPassword("folder-secret");
    expect(unlockDialog()?.textContent).toContain("解锁“内部资料”");
    await submitPassword("folder-secret");
    expect(unlockDialog()).toBeNull();
    expect(publishRequests).toHaveLength(3);
    expect(mocks.toast.success).toHaveBeenCalledWith("公开访问设置已保存");
  });

  it("取消解锁就不发布，之后仍可再试", async () => {
    await click(button("开启公开访问"));
    await click(button("取消"));
    expect(unlockDialog()).toBeNull();
    expect(publishRequests).toHaveLength(1);
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect((button("开启公开访问") as HTMLButtonElement).disabled).toBe(false);
  });

  it("没有权限解锁上级目录时说明原因，不弹密码框", async () => {
    hiddenLockedAncestor = true;
    await click(button("开启公开访问"));
    expect(unlockDialog()).toBeNull();
    expect(mocks.toast.error).toHaveBeenCalledWith("上级目录设有密码，你没有权限解锁，不能公开发布");
  });
});
