import i18n from "@/i18n";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import KnowledgeTreePanel from "../KnowledgeTreePanel";
import MobileKnowledgeTreePanel from "../MobileKnowledgeTreePanel";
import { AppProvider } from "@/store/AppContext";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { loadUnlockedFolderIds } from "@/lib/knowledgeTreePassword";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  list: vi.fn(), remove: vi.fn(), unlockFolder: vi.fn(), choose: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/lib/api", () => ({
  api: { getNote: vi.fn(), getNotebooks: async () => [] },
  getCurrentWorkspace: () => null,
  getServerUrl: () => "http://localhost",
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({
  knowledgeTreeApi: {
    list: mocks.list, listShared: async () => ({ nodes: [] }), remove: mocks.remove, unlockFolder: mocks.unlockFolder,
  },
}));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/components/ui/confirm", () => ({ choose: mocks.choose, confirm: vi.fn(), prompt: vi.fn() }));
vi.mock("@/components/KnowledgeTreeCreateMenuRuntime", () => ({ KnowledgeTreeCreateDropdown: () => null }));
vi.mock("@/components/KnowledgeTreeNodeMenu", () => ({
  default: ({ nodes, onDelete }: { nodes: KnowledgeTreeNode[]; onDelete: (node: KnowledgeTreeNode) => void }) => (
    <button data-testid="delete" onClick={() => onDelete({ ...folder, childCount: nodes.length + 1 })}>删除</button>
  ),
}));
vi.mock("@/components/KnowledgeTreePermissionsDialog", () => ({ default: () => null }));
vi.mock("@/components/NoteTemplatePickerDialog", () => ({ default: () => null }));
vi.mock("@/components/attachmentDetail/AttachmentDetailDrawer", () => ({ default: () => null }));
vi.mock("@/components/knowledgeTreeImport", () => ({}));

const folder = {
  id: "notebook:plan", parentId: null, title: "战略规划", resourceId: "plan", resourceType: "notebook", nodeType: "folder",
  userId: "owner", workspaceId: null, scopeKey: "personal:owner", sortOrder: 0, isDeleted: 0, isExpanded: 0, childCount: 1,
  isPasswordProtected: 1, createdAt: "2026-12-22", updatedAt: "2026-12-22",
  access: {
    nodeId: "notebook:plan", rolePreset: "admin", source: "owner", sourceNodeId: null,
    capabilities: { canView: true, canCreate: true, canEdit: true, canComment: true, canMove: true, canDelete: true, canDownload: true, canReshare: true, canManageMembers: true },
  },
} as KnowledgeTreeNode;
const encode = (payload: object) => `h.${btoa(JSON.stringify(payload))}.s`;
const unlockToken = encode({ userId: "owner", exp: Date.now() / 1000 + 3600 });

describe.each(["桌面", "手机"] as const)("%s目录树删除带密码的目录并保留子内容", (surface) => {
  let root: Root;
  let host: HTMLDivElement;
  const click = (element: Element) => act(async () => (element as HTMLElement).click());
  const passwordDialog = () => document.body.querySelector("[aria-labelledby='folder-password-dialog-title']");

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem("nowen-token", encode({ userId: "owner" }));
    vi.clearAllMocks();
    vi.stubGlobal("matchMedia", () => ({ matches: surface === "手机", addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    mocks.list.mockResolvedValue({ nodes: [folder] });
    mocks.choose.mockResolvedValue("promote");
    mocks.unlockFolder.mockResolvedValue({ success: true, isPasswordProtected: true, unlockToken });
    mocks.remove.mockResolvedValue({ success: true, affectedNodeIds: [folder.id], promotedNodeIds: [] });
    mocks.remove.mockRejectedValueOnce(Object.assign(new Error("目录“战略规划”设有密码，请先解锁"), {
      status: 403, code: "FOLDER_UNLOCK_REQUIRED", payload: { folder: { id: folder.id, title: folder.title } },
    }));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(
      <AppProvider>{surface === "桌面" ? <KnowledgeTreePanel /> : <MobileKnowledgeTreePanel variant="mobile" />}</AppProvider>,
    ));
    await click(host.querySelector("[data-testid='delete']")!);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("先要密码，解锁后接着删除", async () => {
    expect(passwordDialog()?.textContent).toContain("解锁“战略规划”");
    expect(passwordDialog()?.textContent).toContain("不再受这个密码保护");
    expect(mocks.toast.error).not.toHaveBeenCalled();

    const input = passwordDialog()!.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "folder-secret");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click([...passwordDialog()!.querySelectorAll("button")].find((button) => button.textContent?.trim() === "解锁")!);

    expect(mocks.unlockFolder).toHaveBeenCalledWith(folder.id, "folder-secret");
    expect(loadUnlockedFolderIds()).toEqual(new Set([folder.id]));
    expect(mocks.remove.mock.calls).toEqual([[folder.id, "promote"], [folder.id, "promote"]]);
    expect(mocks.toast.success).toHaveBeenCalledOnce();
    expect(passwordDialog()).toBeNull();
  });

  it("不输密码就不删除，并说明原因", async () => {
    await click([...passwordDialog()!.querySelectorAll("button")].find((button) => button.textContent?.trim() === "取消")!);
    expect(passwordDialog()).toBeNull();
    expect(mocks.remove).toHaveBeenCalledOnce();
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.toast.error).toHaveBeenCalledWith("目录“战略规划”设有密码，请先解锁");
  });
});
