import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/i18n/locales/en.json";
import type { WorkspaceMember, WorkspaceRole } from "@/types";

const mocks = vi.hoisted(() => ({
  api: {
    getMe: vi.fn(),
    getWorkspace: vi.fn(),
    getWorkspaceMembers: vi.fn(),
    getWorkspaceGroups: vi.fn(),
    getWorkspaceFeatures: vi.fn(),
    getWorkspaceInvites: vi.fn(),
    getWorkspaceActivity: vi.fn(),
    exportWorkspaceActivity: vi.fn(),
    updateWorkspaceMember: vi.fn(),
  },
  request: vi.fn(),
  saveGeneratedFile: vi.fn(),
  confirm: vi.fn(),
  setWorkspace: vi.fn(),
  openNote: vi.fn(),
  openIssue: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  api: mocks.api,
  getCurrentWorkspace: () => "personal",
  setCurrentWorkspace: mocks.setWorkspace,
  getBaseUrl: () => "https://audit.example.test/api",
}));
vi.mock("@/lib/api/client", () => ({ request: mocks.request, getToken: () => "scope-token" }));
vi.mock("@/lib/generatedFileDownload", () => ({ saveGeneratedFile: mocks.saveGeneratedFile }));
vi.mock("@/lib/noteDeepLink", () => ({ openNoteAppPath: mocks.openNote }));
vi.mock("@/lib/workspaceIssueNavigation", () => ({
  OPEN_NOTIFICATIONS_EVENT: "nowen:open-notifications",
  openWorkspaceIssue: mocks.openIssue,
}));
vi.mock("@/components/ui/confirm", () => ({ confirm: mocks.confirm }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/WorkspaceSwitcher", () => ({
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) => <div role="dialog" aria-label={title}>{children}</div>,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      const value = key.split(".").reduce<unknown>((obj, part) => (obj as Record<string, unknown>)?.[part], en);
      return typeof value === "string" ? value.replace(/{{(\w+)}}/g, (_, name) => String(params?.[name] ?? "")) : String(params?.defaultValue ?? key);
    },
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
}));

import MembersPanel from "@/components/MembersPanel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
function member(i: number, role: WorkspaceRole = "editor"): WorkspaceMember {
  return { workspaceId: "team", userId: `user-${i}`, username: `person-${String(i).padStart(2, "0")}`, role, email: `contact-${i}@test.invalid`, avatarUrl: null, joinedAt: "2026-01-01T00:00:00Z" };
}

describe("workspace team dashboard and member management", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const onClose = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    mocks.api.getMe.mockResolvedValue({ id: "user-0", username: "person-00" });
    mocks.api.getWorkspace.mockImplementation(async (id) => ({ id, name: "Research team", icon: "🏢", ownerId: "user-0", role: "viewer" }));
    mocks.api.getWorkspaceMembers.mockResolvedValue(Array.from({ length: 25 }, (_, i) => member(i, i === 0 ? "viewer" : i % 2 ? "editor" : "viewer")));
    mocks.api.getWorkspaceGroups.mockResolvedValue([
      { id: "group", workspaceId: "team", name: "Researchers", members: [{ userId: "user-22" }] },
    ]);
    mocks.api.getWorkspaceFeatures.mockResolvedValue({ notes: true, tasks: false });
    mocks.api.getWorkspaceInvites.mockResolvedValue([]);
    mocks.api.getWorkspaceActivity.mockResolvedValue({ canViewPermissions: false, items: [], hasMore: false, nextOffset: null });
    mocks.request.mockImplementation(async (url: string) => {
      if (url.startsWith("/notes?")) return [
        { workspaceId: "team", id: "n-doc", title: "Allowed document", isTrashed: 0 },
        { workspaceId: "another", id: "n-foreign", title: "Foreign document" },
      ];
      if (url.startsWith("/workspace-issues?")) return { items: [
        { workspaceId: "team", id: "i-1", title: "Team issue", status: "open" },
        { workspaceId: "another", id: "i-foreign", title: "Foreign issue" },
      ] };
      if (url.startsWith("/notifications?")) return { items: [
        { workspaceId: "team", id: "msg-1", title: "Team message", readAt: null },
        { workspaceId: "another", id: "msg-foreign", title: "Foreign message", readAt: null },
      ], unreadCount: 99 };
      throw new Error("unexpected test request");
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  async function render(initialTab: "overview" | "members" = "members", workspaceId = "team") {
    await act(async () => {
      root.render(<MembersPanel workspaceId={workspaceId} initialTab={initialTab} onClose={onClose} />);
    });
    await act(async () => { await Promise.resolve(); });
  }
  async function click(text: string, container: HTMLElement = host) {
    const button = Array.from(container.querySelectorAll("button")).find((row) => row.textContent?.trim() === text);
    expect(button, text).toBeTruthy();
    await act(async () => { button!.click(); });
  }
  async function change(label: string, value: string) {
    const input = host.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`);
    if (!input) throw Error(`Missing control: ${label}`);
    await act(async () => {
      const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  it("filters read-only summaries by explicit workspace, hides disabled modules, and switches only when a viewer opens an item", async () => {
    await render("overview");
    expect(host.textContent).toContain("Allowed document");
    expect(host.textContent).toContain("Team issue");
    expect(host.textContent).toContain("Team message");
    expect(host.textContent).not.toContain("Foreign");
    expect(host.textContent).not.toContain("99");
    expect(host.textContent).not.toContain(en.workspaceMembers.panel.teamOverview.myTasks);
    expect(mocks.request.mock.calls.map(([url]) => url)).toEqual([
      expect.stringContaining("/notes?workspaceId=team&"),
      expect.stringContaining("/workspace-issues?workspaceId=team&"),
      expect.stringContaining("/notifications?unread=true&workspace=team"),
    ]);
    expect(mocks.api.getWorkspaceInvites).not.toHaveBeenCalled();
    expect(mocks.setWorkspace).not.toHaveBeenCalled();
    await click("Allowed document");
    expect(mocks.setWorkspace).toHaveBeenCalledWith("team");
    expect(mocks.openNote).toHaveBeenCalledWith("n-doc");
  });

  it("does not claim live summaries for a local sync replica", async () => {
    mocks.api.getWorkspace.mockResolvedValue({ id: "team", name: "Replica", ownerId: "sync-remote-owner", role: "viewer" });
    await render("overview");
    expect(host.textContent).toContain(en.workspaceMembers.panel.teamOverview.replica);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("only shows current team member records; searches, combines role/group filters, and paginates", async () => {
    await render();
    expect(host.textContent).toContain("person-19");
    expect(host.textContent).not.toContain("person-24");
    await click(en.workspaceMembers.panel.memberFilter.next);
    expect(host.textContent).toContain("person-24");
    expect(host.textContent).not.toContain("person-19");
    await change(en.workspaceMembers.panel.memberFilter.search, "CONTACT-22");
    expect(host.textContent).toContain("person-22");
    expect(host.textContent).not.toContain("person-24");
    await change(en.workspaceMembers.panel.memberFilter.role, "editor");
    expect(host.textContent).toContain(en.workspaceMembers.panel.memberFilter.empty);
    await change(en.workspaceMembers.panel.memberFilter.role, "viewer");
    await change(en.workspaceMembers.panel.memberFilter.group, "group:group");
    expect(host.textContent).toContain("person-22");
    await click(en.workspaceMembers.panel.memberFilter.reset);
    expect(host.textContent).toContain("person-00");
    expect(host.textContent).not.toContain("person-22");
  });

  it("allows filtering by a former member discovered in authorized audit history", async () => {
    mocks.api.getWorkspaceActivity.mockResolvedValue({ items: [{ id: "former-event", category: "members", actorName: "Former teammate", actorId: "former-id", action: "member_left", targetTitle: "Team", createdAt: "2026-01-02T00:00:00Z" }], hasMore: false, canViewPermissions: true });
    await render();
    await click(en.workspaceMembers.panel.activity);
    const options = [...host.querySelectorAll("option")];
    expect(options.some(option => option.value === "former-id" && option.textContent === "Former teammate")).toBe(true);
  });
  it("supports paged activity without duplicating records and forwards actor filters", async () => {
    const record = (id: string, title: string) => ({ id, category: "docs", actorName: "person-01", actorId: "user-1",
      action: "原动作", actionCode: "create", targetTitle: title, createdAt: "2026-01-02T00:00:00Z" });
    mocks.api.getWorkspaceActivity.mockImplementation(async (_id, _category, _limit, filter) => filter?.offset
      ? { items: [record("a1", "First event"), record("a2", "Second event")], hasMore: false, nextOffset: null }
      : filter?.actorId
      ? { items: [record("a2", "Filtered event")], hasMore: false, nextOffset: null }
      : { items: [record("a1", "First event")], hasMore: true, nextOffset: 40 });
    await render();
    await click(en.workspaceMembers.panel.activity);
    expect(host.textContent).toContain("First event");
    expect(host.textContent).toContain("created content");
    expect(host.textContent).not.toContain("原动作");
    await click(en.workspaceMembers.panel.activityFilter.loadMore);
    expect((host.textContent ?? "").match(/First event/g)).toHaveLength(1);
    expect(host.textContent).toContain("Second event");
    expect(mocks.api.getWorkspaceActivity).toHaveBeenCalledWith("team", "all", 40, { offset: 40 });
    const select = Array.from(host.querySelectorAll("label")).find((label) => label.textContent?.includes(en.workspaceMembers.panel.activityFilter.allActors))?.querySelector("select");
    expect(select).toBeTruthy();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, "user-1");
      select!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(mocks.api.getWorkspaceActivity).toHaveBeenLastCalledWith("team", "all", 40, { actorId: "user-1" });
    expect(host.textContent).toContain("Filtered event");
    expect(host.textContent).not.toContain("First event");
  });

  it("exports filtered audit only for supported manager sessions", async () => {
    mocks.api.getWorkspaceActivity.mockResolvedValue({ canViewPermissions: true, canExport: true, items: [], hasMore: false });
    await render();
    await click(en.workspaceMembers.panel.activity);
    expect(host.textContent).not.toContain(en.workspaceMembers.panel.activityFilter.exportCsv);
    mocks.api.getWorkspace.mockResolvedValue({ id:"another", name:"Audit team", role:"owner" });
    mocks.api.exportWorkspaceActivity.mockResolvedValue({ csv:"timestamp,category", count:0 });
    mocks.saveGeneratedFile.mockResolvedValue(true);
    await render("members","another");
    await click(en.workspaceMembers.panel.activity);
    expect(host.textContent).toContain(en.workspaceMembers.panel.activityFilter.historyNotice);
    await click(en.workspaceMembers.panel.activityFilter.exportCsv);
    expect(mocks.api.exportWorkspaceActivity).toHaveBeenCalledWith("another","all", {
      actorId:undefined,since:undefined,until:undefined,
    });
    expect(mocks.saveGeneratedFile).toHaveBeenCalledWith(expect.any(Blob),"workspace-audit.csv");
  });

  it("discard stale responses on changing the panel workspace", async () => {
    let resolveOld: (data: unknown) => void = () => {};
    mocks.api.getWorkspace.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    await render("members", "team");
    await render("members", "another");
    await act(async () => { resolveOld({ id: "team", name: "Stale team", role: "owner" }); });
    expect(host.textContent).not.toContain("Stale team");
    expect(host.textContent).not.toContain("person-00");
  });
});
