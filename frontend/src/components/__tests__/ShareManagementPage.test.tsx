import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import ShareManagementPage from "@/components/ShareManagementPage";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  getShareManagement: vi.fn(),
  getMe: vi.fn(),
  updateShare: vi.fn(),
  deleteShare: vi.fn(),
  confirm: vi.fn(),
  copyText: vi.fn(),
  deleteNotebookShareLink: vi.fn(),
  revokePublication: vi.fn(),
  unlockFolder: vi.fn(),
  getCurrentWorkspace: vi.fn(),
  setCurrentWorkspace: vi.fn(),
  updatePublicWebOrigin: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  actions: {
    setActiveNote: vi.fn(), setViewMode: vi.fn(), setMobileView: vi.fn(), setSelectedNotebook: vi.fn(),
    setSelectedKnowledgeTreeParent: vi.fn(), clearSelectedTags: vi.fn(), setSearchQuery: vi.fn(),
  },
  siteConfig: {
    publicWebOrigin: "https://note.example.com",
    publicWebOriginSource: "settings",
  },
}));

vi.mock("@/lib/api", () => ({
  api: {
    getShareManagement: mocks.getShareManagement,
    getMe: mocks.getMe,
    updateShare: mocks.updateShare,
    deleteShare: mocks.deleteShare,
    deleteNotebookShareLink: mocks.deleteNotebookShareLink,
    getNote: vi.fn(),
  },
  getCurrentWorkspace: mocks.getCurrentWorkspace,
  setCurrentWorkspace: mocks.setCurrentWorkspace,
}));
vi.mock("@/lib/notebookPublicationApi", () => ({ notebookPublicationApi: { revokePublication: mocks.revokePublication } }));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: { unlockFolder: mocks.unlockFolder } }));
vi.mock("@/lib/clipboard", () => ({ copyText: mocks.copyText }));
vi.mock("@/store/AppContext", () => ({ useAppActions: () => mocks.actions }));
vi.mock("@/hooks/useSiteSettings", () => ({
  useSiteSettings: () => ({
    siteConfig: mocks.siteConfig,
    updatePublicWebOrigin: mocks.updatePublicWebOrigin,
  }),
}));
vi.mock("@/components/ShareModal", () => ({ default: () => <div data-testid="share-modal" /> }));
vi.mock("@/components/NotebookShareDialog", () => ({
  default: ({ notebook }: { notebook: { id: string; name: string } }) => (
    <div data-testid="notebook-share-dialog">{notebook.id}:{notebook.name}</div>
  ),
}));
vi.mock("@/components/ui/confirm", () => ({ confirm: mocks.confirm }));
vi.mock("@/lib/toast", async (original) => ({ ...await original<typeof import("@/lib/toast")>(), toast: mocks.toast }));

const response = {
  items: [{
    id: "share-1", noteId: "note-1", ownerId: "me", shareToken: "abcdefghijklmnopqr",
    shareType: "link", permission: "view", hasPassword: true, expiresAt: null, maxViews: 10,
    viewCount: 2, isActive: 1, createdAt: "2026-07-20T00:00:00Z", updatedAt: "2026-07-21T00:00:00Z",
    noteTitle: "我的公开笔记", notebookId: "nb-1", notebookName: "工作", workspaceId: null,
    workspaceName: null, noteIsTrashed: false, noteMissing: false, effectiveStatus: "active",
  }],
  total: 1, page: 1, pageSize: 20,
  stats: { total: 1, active: 1, disabled: 0, expired: 0, exhausted: 0 },
};

const directoryRow = {
  resourceType: "notebook", noteId: null, mindmapId: null, ownerId: "me", permission: "view", hasPassword: false,
  expiresAt: null, maxViews: null, viewCount: 0, isActive: 1, createdAt: "2026-07-20T00:00:00Z",
  updatedAt: "2026-07-21T00:00:00Z", noteTitle: "产品手册", notebookId: "nb-dir", notebookName: "工作",
  workspaceId: null, workspaceName: null, noteIsTrashed: false, noteMissing: false, effectiveStatus: "active",
};
const directoryResponse = {
  items: [
    { ...directoryRow, id: "publication-1", shareType: "publication", shareToken: "public-token" },
    { ...directoryRow, id: "invite-1", shareType: "invite", shareToken: "invite-token", permission: "edit_auth", maxViews: 3, viewCount: 1 },
  ],
  total: 2, page: 1, pageSize: 20,
  stats: { total: 2, active: 2, disabled: 0, expired: 0, exhausted: 0 },
};

async function flushEffects(rounds = 4) {
  await act(async () => {
    for (let index = 0; index < rounds; index += 1) await Promise.resolve();
  });
}

describe("ShareManagementPage", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    mocks.updateShare.mockReset().mockResolvedValue({});
    mocks.deleteShare.mockReset().mockResolvedValue({});
    mocks.confirm.mockReset().mockResolvedValue(true);
    mocks.copyText.mockReset().mockResolvedValue(true);
    mocks.deleteNotebookShareLink.mockReset().mockResolvedValue({ success: true });
    mocks.revokePublication.mockReset().mockResolvedValue({ success: true, revoked: true });
    mocks.getCurrentWorkspace.mockReset().mockReturnValue("personal");
    mocks.setCurrentWorkspace.mockReset();
    Object.values(mocks.actions).forEach((action) => action.mockReset());
    mocks.getShareManagement.mockReset();
    mocks.getShareManagement.mockResolvedValue(response);
    mocks.getMe.mockReset();
    mocks.getMe.mockResolvedValue({ role: "admin" });
    mocks.updatePublicWebOrigin.mockReset();
    mocks.updatePublicWebOrigin.mockResolvedValue(undefined);
    mocks.siteConfig.publicWebOrigin = "https://note.example.com";
    mocks.siteConfig.publicWebOriginSource = "settings";
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = "";
  });

  it("renders management details and uses server-side status filtering", async () => {
    await act(async () => { root.render(<ShareManagementPage />); });
    await flushEffects();

    expect(host.textContent).toContain("我的公开笔记");
    expect(host.textContent).toContain("正常");
    expect(host.textContent).toContain("已设密码");

    const disabledButton = host.querySelector<HTMLButtonElement>('button[aria-label="已停用"]');
    expect(disabledButton).not.toBeNull();
    await act(async () => disabledButton!.click());
    await flushEffects();

    expect(mocks.getShareManagement).toHaveBeenLastCalledWith(expect.objectContaining({ status: "disabled" }));
  });

  it("reveals secondary filters and removes applied conditions without losing server filtering", async () => {
    await act(async () => root.render(<ShareManagementPage />));
    await flushEffects();
    expect(host.querySelector('select[aria-label="按权限筛选"]')).toBeNull();
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="筛选分享"]')!;
    await act(async () => trigger.click());
    const permission = host.querySelector<HTMLSelectElement>('select[aria-label="按权限筛选"]')!;
    await act(async () => { permission.value = "edit_auth"; permission.dispatchEvent(new Event("change", { bubbles: true })); });
    await flushEffects();
    expect(mocks.getShareManagement).toHaveBeenLastCalledWith(expect.objectContaining({ permission: "edit_auth", page: 1 }));
    expect(host.querySelector('[aria-label="移除权限筛选"]')).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="移除权限筛选"]')!.click());
    await flushEffects();
    expect(mocks.getShareManagement).toHaveBeenLastCalledWith(expect.objectContaining({ permission: undefined }));
  });

  it("combines sorting direction and field in one control", async () => {
    await act(async () => root.render(<ShareManagementPage />));
    await flushEffects();
    const sort = host.querySelector<HTMLSelectElement>('select[aria-label="分享排序"]')!;
    expect(sort).not.toBeNull();
    await act(async () => { sort.value = "expiresAt:asc"; sort.dispatchEvent(new Event("change", { bubbles: true })); });
    await flushEffects();
    expect(mocks.getShareManagement).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "expiresAt", order: "asc" }));
  });

  it("opens secondary actions by keyboard and restores focus on Escape", async () => {
    await act(async () => root.render(<ShareManagementPage />));
    await flushEffects();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="更多分享操作"]')!;
    expect(trigger).not.toBeNull();
    await act(async () => trigger.click());
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu).not.toBeNull();
    const first = menu.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    expect(document.activeElement).toBe(first);
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    expect(document.activeElement).not.toBe(first);
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(mocks.updateShare).not.toHaveBeenCalled();
    expect(mocks.deleteShare).not.toHaveBeenCalled();
  });

  it("preserves confirmation and the selected share ID for destructive menu actions", async () => {
    await act(async () => root.render(<ShareManagementPage />));
    await flushEffects();
    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="更多分享操作"]')!;
    expect(trigger).not.toBeNull();
    await act(async () => trigger.click());
    const menuButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent?.includes(text))!;
    mocks.confirm.mockResolvedValueOnce(false);
    await act(async () => menuButton("删除分享").click());
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ danger: true }));
    expect(mocks.deleteShare).not.toHaveBeenCalled();
    await act(async () => trigger.click());
    await act(async () => menuButton("停用分享").click());
    await flushEffects();
    expect(mocks.updateShare).toHaveBeenCalledWith("share-1", { isActive: 0 });
    expect(mocks.getShareManagement).toHaveBeenCalledTimes(2);
  });

  it("笔记所在目录没解锁时就地要密码，解锁后接着做；取消则不改分享", async () => {
    const locked = Object.assign(new Error("目录“战略规划”设有密码，请先解锁"), {
      code: "FOLDER_UNLOCK_REQUIRED", payload: { folder: { id: "notebook:plan", title: "战略规划" } },
    });
    mocks.updateShare.mockRejectedValueOnce(locked).mockRejectedValueOnce(locked);
    mocks.unlockFolder.mockReset().mockResolvedValue({ unlockToken: "h.e30=.s" });
    Object.values(mocks.toast).forEach((mock) => mock.mockReset());
    await act(async () => root.render(<ShareManagementPage />));
    await flushEffects();
    const rotate = async () => {
      await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="更多分享操作"]')!.click());
      await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find((button) => button.textContent?.includes("轮换链接"))!.click());
      await flushEffects();
    };
    const dialog = () => document.querySelector("[aria-labelledby='folder-password-dialog-title']");
    const dialogButton = (text: string) => [...dialog()!.querySelectorAll("button")].find((button) => button.textContent?.trim() === text)!;

    await rotate();
    expect(dialog()?.textContent).toContain("解锁“战略规划”");
    await act(async () => dialogButton("取消").click());
    expect(dialog()).toBeNull();
    expect(mocks.updateShare).toHaveBeenCalledOnce();
    expect(mocks.toast.error).toHaveBeenCalledWith("目录“战略规划”设有密码，请先解锁");

    await rotate();
    const input = dialog()!.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "folder-secret");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => dialogButton("解锁").click());
    await flushEffects();
    expect(mocks.unlockFolder).toHaveBeenCalledWith("notebook:plan", "folder-secret");
    expect(mocks.updateShare).toHaveBeenCalledTimes(3);
    expect(mocks.updateShare).toHaveBeenLastCalledWith("share-1", { rotateToken: true });
    expect(mocks.toast.success).toHaveBeenCalledWith("已生成新的分享链接");
    expect(dialog()).toBeNull();
  });

  it("keeps password filtering and clearing explicit after collapsing the panel", async () => {
    await act(async () => root.render(<ShareManagementPage />));
    await flushEffects();
    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="筛选分享"]')!;
    await act(async () => trigger.click());
    const password = host.querySelector<HTMLSelectElement>('[aria-label="按密码筛选"]')!;
    await act(async () => { password.value = "yes"; password.dispatchEvent(new Event("change", { bubbles: true })); });
    await flushEffects();
    expect(mocks.getShareManagement).toHaveBeenLastCalledWith(expect.objectContaining({ hasPassword: true }));
    await act(async () => password.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
    expect(host.querySelector('[aria-label="移除密码筛选"]')).not.toBeNull();
    const clear = [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "清空筛选")!;
    await act(async () => clear.click());
    await flushEffects();
    expect(mocks.getShareManagement).toHaveBeenLastCalledWith(expect.objectContaining({ hasPassword: undefined, status: undefined, page: 1 }));
  });

  it("keeps server pagination and resets to page one when changing status", async () => {
    mocks.getShareManagement.mockResolvedValue({ ...response, total: 21 });
    await act(async () => root.render(<ShareManagementPage />));
    await flushEffects();
    const next = [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "下一页")!;
    await act(async () => next.click());
    await flushEffects();
    expect(mocks.getShareManagement).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="已过期"]')!.click());
    await flushEffects();
    expect(mocks.getShareManagement).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, status: "expired" }));
  });

  it("renders the empty state when the response omits items", async () => {
    mocks.getShareManagement.mockResolvedValue({
      total: 0,
      page: 1,
      pageSize: 20,
      stats: { total: 0, active: 0, disabled: 0, expired: 0, exhausted: 0 },
    });

    await act(async () => { root.render(<ShareManagementPage />); });
    await flushEffects();

    expect(host.textContent).toContain("还没有符合条件的分享链接");
  });

  describe("目录分享链接", () => {
    const tableRow = (index: number) => host.querySelectorAll<HTMLElement>("tbody tr")[index];
    const openMenu = async (index: number) => {
      await act(async () => tableRow(index).querySelector<HTMLButtonElement>('[aria-label="更多分享操作"]')!.click());
      return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    };

    const clickClose = async () => {
      const close = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((button) => button.textContent === "关闭链接")!;
      await act(async () => close.click());
      await flushEffects();
    };

    beforeEach(async () => {
      mocks.getShareManagement.mockResolvedValue(directoryResponse);
      await act(async () => root.render(<ShareManagementPage />));
      await flushEffects();
    });

    it("标明链接类型，复制各自的真实地址，不把没有统计的访问次数显示成 0", async () => {
      expect(tableRow(0).textContent).toContain("产品手册");
      expect(tableRow(0).textContent).toContain("目录 · 公开链接");
      expect(tableRow(0).textContent).toContain("不统计");
      expect(tableRow(0).textContent).not.toContain("0 / 不限");
      expect(tableRow(1).textContent).toContain("目录 · 邀请链接");
      expect(tableRow(1).textContent).toContain("已加入 1 / 3");

      await act(async () => tableRow(0).querySelector<HTMLButtonElement>('[aria-label="复制链接"]')!.click());
      await act(async () => tableRow(1).querySelector<HTMLButtonElement>('[aria-label="复制链接"]')!.click());
      expect(mocks.copyText.mock.calls).toEqual([
        ["https://note.example.com/public/public-token"],
        ["https://note.example.com/notebook-share/invite-token"],
      ]);
    });

    it("确认后用目录自己的接口关闭链接，取消则不动，也不提供目录不支持的操作", async () => {
      const labels = (await openMenu(0)).map((button) => button.textContent);
      expect(labels).toEqual(["打开分享", "打开原目录", "关闭链接"]);
      mocks.confirm.mockResolvedValueOnce(false);
      await clickClose();
      expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ danger: true }));
      expect(mocks.revokePublication).not.toHaveBeenCalled();

      await openMenu(0);
      await clickClose();
      expect(mocks.revokePublication).toHaveBeenCalledWith("nb-dir");
      expect(mocks.deleteNotebookShareLink).not.toHaveBeenCalled();

      await openMenu(1);
      await clickClose();
      expect(mocks.deleteNotebookShareLink).toHaveBeenCalledWith("nb-dir");
      expect(mocks.revokePublication).toHaveBeenCalledTimes(1);
      expect(mocks.updateShare).not.toHaveBeenCalled();
      expect(mocks.deleteShare).not.toHaveBeenCalled();
      expect(mocks.getShareManagement).toHaveBeenCalledTimes(3);
    });

    it("编辑时打开目录分享设置，而不是笔记分享弹窗", async () => {
      await act(async () => tableRow(1).querySelector<HTMLButtonElement>('[aria-label="编辑分享"]')!.click());
      expect(host.querySelector('[data-testid="notebook-share-dialog"]')?.textContent).toBe("nb-dir:产品手册");
      expect(host.querySelector('[data-testid="share-modal"]')).toBeNull();
    });

    it("窗口重新获得焦点时刷新刚分享的目录和链接", async () => {
      mocks.getShareManagement.mockResolvedValue({
        ...directoryResponse,
        items: [
          { ...directoryRow, id: "publication-new", noteTitle: "新分享目录", shareType: "publication", shareToken: "new-token" },
          ...directoryResponse.items,
        ],
        total: 3,
        stats: { ...directoryResponse.stats, total: 3, active: 3 },
      });
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      await flushEffects();
      expect(mocks.getShareManagement).toHaveBeenCalledTimes(2);
      expect(tableRow(0).textContent).toContain("新分享目录");
      expect(tableRow(0).textContent).toContain("目录 · 公开链接");
      expect(tableRow(0).querySelector<HTMLButtonElement>('[aria-label="复制链接"]')).not.toBeNull();
    });

    it("点标题打开原目录，目录在别的空间时先切换空间", async () => {
      const switched = vi.fn();
      window.addEventListener("nowen:workspace-changed", switched);
      await act(async () => tableRow(0).querySelector<HTMLButtonElement>('button[title="产品手册"]')!.click());
      expect(mocks.setCurrentWorkspace).not.toHaveBeenCalled();
      expect(mocks.actions.setSelectedNotebook).toHaveBeenLastCalledWith("nb-dir");
      expect(mocks.actions.setViewMode).toHaveBeenLastCalledWith("notebook");
      expect(mocks.actions.setMobileView).toHaveBeenLastCalledWith("list");

      mocks.getShareManagement.mockResolvedValue({
        ...directoryResponse, items: [{ ...directoryResponse.items[0], workspaceId: "ws-1", workspaceName: "协作空间" }],
      });
      await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "刷新")!.click());
      await flushEffects();
      await act(async () => tableRow(0).querySelector<HTMLButtonElement>('button[title="产品手册"]')!.click());
      expect(mocks.setCurrentWorkspace).toHaveBeenCalledWith("ws-1");
      expect(switched).toHaveBeenCalledTimes(1);
      expect(mocks.setCurrentWorkspace.mock.invocationCallOrder[0])
        .toBeLessThan(mocks.actions.setSelectedNotebook.mock.invocationCallOrder[1]);
      window.removeEventListener("nowen:workspace-changed", switched);
    });
  });

  describe("切回窗口时自动刷新", () => {
    let now = 0;
    beforeEach(() => {
      now = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => now);
    });
    afterEach(() => { vi.mocked(Date.now).mockRestore(); });

    const openPage = async () => {
      await act(async () => { root.render(<ShareManagementPage />); });
      await flushEffects();
    };
    // 每次切回都隔 1 秒，避免被当成同一次切换合并掉
    const returnToWindow = async () => {
      now += 1000;
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      await flushEffects();
    };

    it("刷新失败时保留原来的列表，下次切回再更新", async () => {
      await openPage();
      mocks.getShareManagement.mockRejectedValueOnce(new Error("Failed to fetch"));
      await returnToWindow();
      expect(mocks.getShareManagement).toHaveBeenCalledTimes(2);
      expect(host.textContent).toContain("我的公开笔记");
      expect(host.textContent).not.toContain("暂时无法连接服务器");

      mocks.getShareManagement.mockResolvedValueOnce({
        ...response, items: [{ ...response.items[0], noteTitle: "刚分享的笔记" }],
      });
      await returnToWindow();
      expect(host.textContent).toContain("刚分享的笔记");
    });

    it("首次加载失败后切回，等待时仍显示报错，成功后换成列表", async () => {
      mocks.getShareManagement.mockRejectedValueOnce(new Error("Failed to fetch"));
      await openPage();
      let finish!: (value: unknown) => void;
      mocks.getShareManagement.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      await returnToWindow();
      expect(host.textContent).toContain("暂时无法连接服务器");
      expect(host.textContent).not.toContain("还没有符合条件的分享链接");

      await act(async () => { finish(response); });
      await flushEffects();
      expect(host.textContent).toContain("我的公开笔记");
      expect(host.textContent).not.toContain("暂时无法连接服务器");
    });

    it("自动刷新顶替了还没返回的加载时，失败要报错，不能显示成没有分享", async () => {
      mocks.getShareManagement
        .mockReturnValueOnce(new Promise(() => {}))
        .mockRejectedValueOnce(new Error("Failed to fetch"));
      await openPage();
      await returnToWindow();
      expect(host.textContent).toContain("暂时无法连接服务器");
      expect(host.textContent).not.toContain("还没有符合条件的分享链接");
    });

    it("自动刷新期间仍能手动刷新，手动刷新失败会报错", async () => {
      await openPage();
      mocks.getShareManagement
        .mockReturnValueOnce(new Promise(() => {}))
        .mockRejectedValueOnce(new Error("Failed to fetch"));
      await returnToWindow();
      const refresh = Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.trim() === "刷新");
      await act(async () => refresh!.click());
      await flushEffects();
      expect(mocks.getShareManagement).toHaveBeenCalledTimes(3);
      expect(host.textContent).toContain("暂时无法连接服务器");
    });
  });

  it.each(["zh-TW", "en", "ja", "ko"])("renders localized share controls and keeps note content untouched (%s)", async (language) => {
    await i18n.changeLanguage(language);
    mocks.siteConfig.publicWebOrigin = "http://localhost:5173";
    await act(async () => { root.render(<ShareManagementPage />); });
    await flushEffects();
    const t = i18n.getFixedT(language);
    for (const key of ["heading", "localMessage", "originConfigure", "active", "passwordSet", "view", "content", "copyLink"]) {
      expect(i18n.exists(`shareManagementUi.${key}`, { lng: language, fallbackLng: false })).toBe(true);
      expect(host.textContent).toContain(t(`shareManagementUi.${key}`));
    }
    expect(host.textContent).toContain("我的公开笔记");
    expect(host.querySelector(`select[aria-label="${t("shareManagementUi.sort")}"]`)).not.toBeNull();
    expect(mocks.updateShare).not.toHaveBeenCalled();
    expect(mocks.deleteShare).not.toHaveBeenCalled();
  });

  it("uses a compact localhost banner and reveals details on demand", async () => {
    mocks.siteConfig.publicWebOrigin = "http://localhost:5173";

    await act(async () => { root.render(<ShareManagementPage />); });
    await flushEffects();

    expect(host.textContent).toContain("当前分享地址为 localhost，仅本机可访问。");
    expect(host.textContent).toContain("配置公开地址");
    expect(host.textContent).not.toContain("地址来源");

    const configureButton = Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.includes("配置公开地址"));
    expect(configureButton).toBeTruthy();
    await act(async () => {
      configureButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    await flushEffects();

    expect(host.textContent).toContain("地址来源");
    expect(host.textContent).toContain("管理员设置");
    expect(host.textContent).toContain("独立公开地址");
  });
});
