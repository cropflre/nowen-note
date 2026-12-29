// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MotionGlobalConfig } from "framer-motion";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";

const mocks = vi.hoisted(() => ({
  current: "personal",
  getWorkspaces: vi.fn(),
  getMe: vi.fn(),
  setWorkspace: vi.fn(),
  createWorkspace: vi.fn(),
  joinWorkspace: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/api", () => ({
  api: {
    getWorkspaces: mocks.getWorkspaces,
    getMe: mocks.getMe,
    createWorkspace: mocks.createWorkspace,
    joinWorkspace: mocks.joinWorkspace,
  },
  getCurrentWorkspace: () => mocks.current,
  setCurrentWorkspace: mocks.setWorkspace,
}));
vi.mock("@/lib/realtime", () => ({ realtime: { on: () => () => undefined } }));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/components/MembersPanel", () => ({ default: () => null }));
vi.mock("@/components/ContextMenu", () => ({ default: () => null }));
vi.mock("@/components/EmojiPicker", () => ({ default: () => null }));

import WorkspaceSwitcher from "@/components/WorkspaceSwitcher";

const cases = [
  ["zh-CN", "创建团队空间", "使用邀请码加入"],
  ["zh-TW", "建立團隊空間", "使用邀請碼加入"],
  ["en", "Create team workspace", "Join with invite code"],
  ["ja", "チームスペースを作成", "招待コードで参加"],
  ["ko", "팀 작업 공간 만들기", "초대 코드로 참여"],
] as const;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
MotionGlobalConfig.skipAnimations = true;

describe("workspace switcher localizes dropdown and create/join dialogs", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.current = "personal";
    mocks.getWorkspaces.mockResolvedValue([{
      id: "team", name: "工作区原名", description: "团队描述", icon: "🏢",
      role: "editor", memberCount: 3, ownerId: "owner",
    }]);
    mocks.getMe.mockResolvedValue({ role: "user" });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const render = async () => {
    await act(async () => root.render(createElement(WorkspaceSwitcher)));
  };
  const click = async (text: string) => {
    const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === text);
    expect(button, text).toBeTruthy();
    await act(async () => button!.click());
  };
  const openDropdown = async () => {
    const button = host.querySelector<HTMLButtonElement>("button")!;
    await act(async () => button.click());
  };

  it("opens the real workspaces in collapsed navigation and supports accessible keyboard dismissal", async () => {
    await i18n.changeLanguage("en");
    await act(async () => root.render(createElement(WorkspaceSwitcher, { collapsed: true })));
    await openDropdown();
    const trigger = host.querySelector<HTMLButtonElement>("button")!;
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(host.textContent).toContain("工作区原名");
    const row = [...host.querySelectorAll<HTMLButtonElement>("button")].find(item => item.title === "工作区原名");
    expect(row).toBeTruthy();
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
    await openDropdown();
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find(item => item.title === "工作区原名")!.click());
    expect(mocks.setWorkspace).toHaveBeenCalledWith("team");
  });

  it("shows the local role instead of counting a single replica as the whole team", async () => {
    mocks.getWorkspaces.mockResolvedValue([{ id: "team", name: "NAS", ownerId: "sync-remote-owner", role: "editor", memberCount: 1 }]);
    await i18n.changeLanguage("zh-CN");
    await render();
    await openDropdown();
    expect(host.textContent).toContain("成员请在服务器查看");
    expect(host.textContent).not.toContain(i18n.t("workspaceMembers.membersCount", { count: 1 }));
  });

  it.each(cases)("opens localized create and join dialogs in %s without making any mutation", async (language, createLabel, joinLabel) => {
    await i18n.changeLanguage(language);
    await render();
    await openDropdown();
    expect(host.textContent).toContain(createLabel);
    expect(host.textContent).toContain(joinLabel);
    expect(host.textContent).toContain("工作区原名");
    expect(host.textContent).toContain(i18n.t("workspaceMembers.roles.editor"));
    expect(host.textContent).toContain(i18n.t("workspaceMembers.membersCount", { count: 3 }));

    await click(createLabel);
    expect(host.querySelector("h3")?.textContent).toBe(createLabel);
    expect(host.textContent).toContain(i18n.t("workspaceManagement.fieldName"));
    expect(host.textContent).toContain(i18n.t("workspaceSwitcher.descriptionOptional"));
    expect(host.querySelector("input")?.getAttribute("placeholder")).toBe(i18n.t("workspaceSwitcher.namePlaceholder"));
    expect(host.querySelector('button[aria-label="' + i18n.t("common.close") + '"]')).toBeTruthy();
    if (language === "en") expect(host.textContent).not.toMatch(/\p{Script=Han}/u);
    await click(i18n.t("common.cancel"));

    await openDropdown();
    await click(joinLabel);
    expect(host.querySelector("h3")?.textContent).toBe(i18n.t("workspaceSwitcher.joinTitle"));
    expect(host.textContent).toContain(i18n.t("workspaceSwitcher.inviteCode"));
    expect(host.textContent).toContain(i18n.t("workspaceSwitcher.inviteHint"));
    if (language === "en") expect(host.textContent).not.toMatch(/\p{Script=Han}/u);
    await click(i18n.t("common.cancel"));

    expect(mocks.createWorkspace).not.toHaveBeenCalled();
    expect(mocks.joinWorkspace).not.toHaveBeenCalled();
    expect(mocks.setWorkspace).not.toHaveBeenCalled();
  });

  it("updates the selected team's role and actions when the UI language changes, preserving its original name", async () => {
    mocks.current = "team";
    await i18n.changeLanguage("zh-CN");
    await render();
    await openDropdown();
    await act(async () => { await i18n.changeLanguage("en"); });
    expect(host.textContent).toContain("工作区原名");
    expect(host.textContent).toContain("Editor");
    expect(host.textContent).toContain("Members (3)");
    expect(host.textContent).toContain("Create team workspace");
    expect(host.textContent).toContain("Join with invite code");
    expect(mocks.getWorkspaces).toHaveBeenCalledTimes(1);
  });

  it("shows a localized server invitation error with a mocked join only", async () => {
    await i18n.changeLanguage("en");
    mocks.joinWorkspace.mockRejectedValue(new Error("邀请码已过期"));
    await render();
    await openDropdown();
    await click("Join with invite code");
    const input = host.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "expired");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Join");
    expect(mocks.joinWorkspace).toHaveBeenCalledWith("EXPIRED");
    expect(mocks.toast.error).toHaveBeenCalledWith("Invite code expired");
    expect(mocks.setWorkspace).not.toHaveBeenCalled();
  });
});
