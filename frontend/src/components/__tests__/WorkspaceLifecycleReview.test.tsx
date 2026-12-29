// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceDeletionPreview } from "@/types";

const mocks = vi.hoisted(() => ({
  preview: vi.fn(), deleteWorkspace: vi.fn(), archiveWorkspace: vi.fn(), restoreWorkspace: vi.fn(),
  success: vi.fn(), t: (key: string) => key,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock("@/lib/api", () => ({ api: {
  getWorkspaceDeletionPreview: mocks.preview, deleteWorkspace: mocks.deleteWorkspace,
  archiveWorkspace: mocks.archiveWorkspace, restoreWorkspace: mocks.restoreWorkspace,
} }));
vi.mock("@/lib/toast", () => ({ toast: { success: mocks.success } }));
import WorkspaceLifecycleReview from "../WorkspaceLifecycleReview";

const baseline: WorkspaceDeletionPreview = {
  workspaceId: "team", workspaceName: "团队", ownerId: "owner", archivedAt: null,
  requiresServer: false, canDelete: true, token: "exact-review",
  resources: [{ resource: "notes", count: 4, disposition: "transfer" }],
};
const deleted = vi.fn(), changed = vi.fn(), close = vi.fn();
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.appendChild(host);
  root = createRoot(host);
  mocks.preview.mockResolvedValue(baseline);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const render = async () => act(async () => root.render(
  <WorkspaceLifecycleReview workspace={{ id: "team", name: "团队" }} onDeleted={deleted} onChanged={changed} onClose={close}/>
));
const button = (key: string) => [...host.querySelectorAll("button")].find(el => el.textContent?.includes(key))!;

it("DCC-007: deletion preview keeps names and current token mandatory before destructive workspace action", async () => {
  await render();
  expect(host.textContent).toContain("4");
  const confirm = button("workspaceManagement.confirmDelete");
  expect(confirm.disabled).toBe(true);
  const input = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input,"错误");
    input.dispatchEvent(new Event("input",{bubbles:true}));
  });
  expect(confirm.disabled).toBe(true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input,"团队");
    input.dispatchEvent(new Event("input",{bubbles:true}));
  });
  expect(confirm.disabled).toBe(false);
  await act(async () => confirm.click());
  expect(mocks.deleteWorkspace).toHaveBeenCalledWith("team",{token:"exact-review",confirmName:"团队"});
  expect(deleted).toHaveBeenCalledOnce();
});

it("blocked or replica resources never enable deletion; explicit archive preserves data", async () => {
  mocks.preview.mockResolvedValue({...baseline,canDelete:false,resources:[{resource:"workspace_issues",count:2,disposition:"blocked"}]});
  await render();
  expect(button("workspaceManagement.confirmDelete").disabled).toBe(true);
  expect(host.textContent).toContain("workspaceManagement.lifecycle.blocked");
  await act(async () => button("workspaceManagement.lifecycle.archiveAction").click());
  expect(mocks.archiveWorkspace).toHaveBeenCalledWith("team");
  expect(mocks.deleteWorkspace).not.toHaveBeenCalled();
  expect(changed).toHaveBeenCalledOnce();
  mocks.preview.mockResolvedValue({...baseline,canDelete:false,requiresServer:true});
  await act(async () => button("workspaceManagement.lifecycle.refresh").click());
  expect(button("workspaceManagement.confirmDelete").disabled).toBe(true);
  expect(button("workspaceManagement.lifecycle.archiveAction")).toBeUndefined();
  expect(host.textContent).toContain("workspaceManagement.lifecycle.requiresServer");
});

it("preview fetch failure leaves all destructive operations disabled", async () => {
  mocks.preview.mockRejectedValue(new Error("offline"));
  await render();
  expect(button("workspaceManagement.confirmDelete").disabled).toBe(true);
  expect(host.textContent).toContain("workspaceManagement.lifecycle.previewFailed");
  expect(mocks.deleteWorkspace).not.toHaveBeenCalled();
});
