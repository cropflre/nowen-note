import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ list: vi.fn(), read: vi.fn(), readAll: vi.fn(), updatePreference: vi.fn(), local: false }));
vi.mock("@/lib/api", () => ({ api: { notifications: { list: mocks.list, read: mocks.read, readAll: mocks.readAll, updatePreference: mocks.updatePreference } }, SERVER_URL_CHANGED_EVENT: "nowen:server-url-changed" }));
vi.mock("@/lib/mobileLocalMode", () => ({ isMobileLocalMode: () => mocks.local }));
vi.mock("@/lib/workspaceIssueNavigation", () => ({ OPEN_NOTIFICATIONS_EVENT: "nowen:open-notifications", NOTIFICATIONS_CHANGED_EVENT: "nowen:notifications-changed" }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
import NotificationCenter from "../NotificationCenter";

const item = { id: "notice-one", workspaceId: "team", workspaceName: "团队", type: "issue_commented", actorName: "成员", resourceId: "issue-one", title: "讨论手机布局", body: "新的回复", readAt: null, createdAt: "2026-09-29T01:00:00Z" };
describe("站内通知中心", () => {
  let root: Root;
  let host: HTMLDivElement;
  const count = vi.fn();
  const openIssue = vi.fn();
  const openComment = vi.fn();
  async function mount() { await act(async () => root.render(<NotificationCenter onUnreadChange={count} onOpenIssue={openIssue} onOpenComment={openComment} />)); }
  async function open() { await act(async () => window.dispatchEvent(new Event("nowen:open-notifications"))); }
  function button(text: string) { return [...document.querySelectorAll("button")].find((element) => element.textContent === text)!; }
  beforeEach(() => {
    vi.clearAllMocks(); vi.useFakeTimers(); mocks.local = false;
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mocks.list.mockResolvedValue({ items: [item], total: 1, unreadCount: 1 });
    openComment.mockResolvedValue(undefined);
    mocks.read.mockResolvedValue({ success: true }); mocks.readAll.mockResolvedValue({ success: true });
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });

  it("全局只轮询一次并更新未读数，卸载后停止轮询", async () => {
    await mount(); expect(count).toHaveBeenCalledWith(1);
    expect(mocks.list).toHaveBeenCalledWith(false, 0, 1);
    await act(async () => vi.advanceTimersByTimeAsync(45000));
    expect(mocks.list).toHaveBeenCalledTimes(2);
    await act(async () => root.unmount());
    await act(async () => vi.advanceTimersByTimeAsync(90000));
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it("打开通知、筛选未读并标记全部已读", async () => {
    await mount(); await open(); expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => button("notificationCenter.unread").click());
    expect(mocks.list).toHaveBeenLastCalledWith(true, 0, 30);
    mocks.list.mockResolvedValue({ items: [], total: 0, unreadCount: 0 });
    await act(async () => button("notificationCenter.readAll").click());
    expect(mocks.readAll).toHaveBeenCalledTimes(1); expect(count).toHaveBeenLastCalledWith(0);
  });

  it("工作区及提及过滤在服务端分页，当前筛选已读不改全局角标语义", async () => {
    const workspaceOptions = [{ id: "team", name: "团队" }, { id: "other", name: "其他团队" }];
    mocks.list.mockImplementation((_unread, offset = 0, limit = 30, filters) => Promise.resolve({
      items: (filters ? [{ ...item, id: offset ? "second" : "first", type: "issue_mentioned" }] : [item]).slice(0, limit),
      total: filters ? 2 : 3, unreadCount: 3, filteredUnreadCount: filters ? 2 : 3, workspaceOptions,
    }));
    await mount(); await open();
    await act(async () => {
      const select = document.querySelector<HTMLSelectElement>("select")!;
      select.value = "team";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(mocks.list).toHaveBeenLastCalledWith(false, 0, 30, { workspace: "team", direct: undefined });
    await act(async () => button("editorTaskAudit.notificationCenter1").click());
    expect(mocks.list).toHaveBeenLastCalledWith(false, 0, 30, { workspace: "team", direct: true });
    await act(async () => button("issues.more").click());
    expect(mocks.list).toHaveBeenLastCalledWith(false, 1, 30, { workspace: "team", direct: true });
    await act(async () => button("notificationCenter.readFiltered").click());
    expect(mocks.readAll).toHaveBeenCalledWith({ workspace: "team", direct: true });
    expect(count).toHaveBeenLastCalledWith(3);
  });

  it("过滤接口未升级则阻止误将所有通知标为已读", async () => {
    await mount(); await open();
    await act(async () => button("editorTaskAudit.notificationCenter1").click());
    expect(document.body.textContent).toContain("notificationCenter.filterUpgradeRequired");
    expect(button("notificationCenter.readFiltered").disabled).toBe(true);
    expect(mocks.readAll).not.toHaveBeenCalled();
  });

  it("按工作区设置订阅与免打扰仅影响提醒数，保留未读和历史", async () => {
    let preference = { workspaceId: "team", name: "团队", subscription: "all", mutedUntil: null as string | null };
    mocks.list.mockImplementation(() => Promise.resolve({ items: [item], total: 1, unreadCount: 5, attentionUnreadCount: preference.subscription === "all" && !preference.mutedUntil ? 5 : 2, workspacePreferences: [preference] }));
    mocks.updatePreference.mockImplementation((_id, changes) => {
      preference = { ...preference, ...(changes.subscription ? { subscription: changes.subscription } : {}), ...(changes.muteForMinutes ? { mutedUntil: "2099-12-30T00:00:00Z" } : {}) };
      return Promise.resolve(preference);
    });
    await mount(); await open();
    expect(count).toHaveBeenLastCalledWith(5);
    const select = [...document.querySelectorAll<HTMLSelectElement>("details select")].find((element) => [...element.options].some((option) => option.value === "direct"))!;
    await act(async () => { select.value = "direct"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(mocks.updatePreference).toHaveBeenLastCalledWith("team", { subscription: "direct" });
    expect(count).toHaveBeenLastCalledWith(2);
    expect(document.body.textContent).toContain("notificationCenter.attentionSummary");
    expect(document.body.textContent).toContain(item.title);
    expect(mocks.readAll).not.toHaveBeenCalled(); expect(mocks.read).not.toHaveBeenCalled();
    await act(async () => button("notificationCenter.muteHour").click());
    expect(mocks.updatePreference).toHaveBeenLastCalledWith("team", { muteForMinutes: 60 });
    expect(document.body.textContent).toContain("notificationCenter.mutedUntil");
  });

  it("旧服务端不显示不可用的提醒设置，保留全量未读数", async () => {
    await mount(); await open();
    expect(document.body.textContent).not.toContain("notificationCenter.preferencesHelp");
    expect(count).toHaveBeenLastCalledWith(1);
    expect(mocks.updatePreference).not.toHaveBeenCalled();
  });

  it("点击通知先标记本人通知已读，再打开对应工作区议题", async () => {
    await mount(); await open();
    await act(async () => document.querySelector<HTMLButtonElement>("button p.font-medium")!.parentElement!.click());
    expect(mocks.read).toHaveBeenCalledWith(item.id);
    expect(openIssue).toHaveBeenCalledWith(item.resourceId, item.workspaceId);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("评论通知标已读后定位评论，个人空间不走议题跳转", async () => {
    const comment = { ...item, resourceType: "note_comment", resourceId: "comment-one", commentId: "comment-one", noteId: "note-one", workspaceId: null, workspaceName: null, type: "note_commented" };
    mocks.list.mockResolvedValue({ items: [comment], total: 1, unreadCount: 1 });
    await mount(); await open();
    expect(document.body.textContent).toContain("commentCenter.personal");
    await act(async () => document.querySelector<HTMLButtonElement>("button p.font-medium")!.parentElement!.click());
    expect(mocks.read).toHaveBeenCalledWith(comment.id);
    expect(openComment).toHaveBeenCalledWith("note-one", "comment-one");
    expect(mocks.read.mock.invocationCallOrder[0]).toBeLessThan(openComment.mock.invocationCallOrder[0]);
    expect(openIssue).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("通知中心提供评论管理入口", async () => {
    const listener = vi.fn(); window.addEventListener("nowen:open-comment-center", listener);
    try {
      await mount(); await open(); await act(async () => button("commentCenter.title").click());
      expect(listener).toHaveBeenCalledOnce(); expect(document.querySelector('[role="dialog"]')).toBeNull();
    } finally { window.removeEventListener("nowen:open-comment-center", listener); }
  });

  it("通知权限过期显示错误且不跳转", async () => {
    mocks.read.mockRejectedValue(new Error("通知不存在"));
    await mount(); await open();
    await act(async () => document.querySelector<HTMLButtonElement>("button p.font-medium")!.parentElement!.click());
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("通知不存在");
    expect(openIssue).not.toHaveBeenCalled();
  });

  it("分页后定期刷新未读数保留已经加载的通知", async () => {
    const firstPage = Array.from({ length: 30 }, (_, index) => ({ ...item, id: `notice-${index}`, title: `通知 ${index}` }));
    mocks.list.mockImplementation((_unread: boolean, offset = 0, limit = 30) => Promise.resolve({ items: offset ? [{ ...item, id: "last-notice", title: "最后一条通知" }] : firstPage.slice(0, limit), total: 31, unreadCount: 31 }));
    await mount(); await open();
    await act(async () => button("issues.more").click());
    expect(document.body.textContent).toContain("最后一条通知");
    await act(async () => vi.advanceTimersByTimeAsync(45000));
    expect(document.body.textContent).toContain("最后一条通知");
    expect(mocks.list).toHaveBeenLastCalledWith(false, 0, 1);
  });

  it.each(["nowen:server-url-changed", "nowen:token-changed"])("身份切换使旧请求失效：%s", async (event) => {
    let resolve!: (value: unknown) => void;
    mocks.list.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    await mount();
    mocks.list.mockResolvedValue({ items: [], total: 0, unreadCount: 0 });
    await act(async () => window.dispatchEvent(new Event(event)));
    await act(async () => resolve({ items: [item], total: 1, unreadCount: 9 }));
    expect(count).not.toHaveBeenCalledWith(9);
    await open(); expect(document.body.textContent).not.toContain(item.title);
  });

  it("Escape 关闭弹层，本地离线模式不访问远端", async () => {
    await mount(); await open();
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    mocks.local = true; mocks.list.mockClear(); await act(async () => window.dispatchEvent(new Event("nowen:server-url-changed")));
    await act(async () => vi.advanceTimersByTimeAsync(45000)); expect(mocks.list).not.toHaveBeenCalled();
  });
});
