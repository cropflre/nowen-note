import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import McpOAuthConsent from "../McpOAuthConsent";

const mocks = vi.hoisted(() => ({ status: vi.fn(), notebooks: vi.fn(), consent: vi.fn(), current: vi.fn() }));
vi.mock("@/lib/api", () => ({ getBaseUrl: () => "/api" }));
vi.mock("@/lib/mcpConnections", async original => ({
  ...await original<typeof import("@/lib/mcpConnections")>(), createMcpConnectionSession: () => mocks,
}));

let root: Root, host: HTMLDivElement;
beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  vi.resetAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState(null, "", "/mcp-consent#state=abc");
  mocks.status.mockResolvedValue({ enabled: true, available: true, publicUrl: window.location.origin + "/mcp", allowWrite: true });
  mocks.notebooks.mockResolvedValue({ notebooks: [
    { id: "a", name: "工作", parentId: null, canWrite: true },
    { id: "b", name: "团队", parentId: null, workspaceId: "ws", workspaceName: "Team", canWrite: false },
  ] });
  mocks.current.mockReturnValue(true);
  mocks.consent.mockResolvedValue({ redirect: "https://example.org/invalid" });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<McpOAuthConsent userId="user-a" username="alice"/>));
});
afterEach(() => {
  act(() => root.unmount()); host.remove(); window.history.replaceState(null, "", "/");
});
const click = async (node: HTMLElement) => act(async () => node.click());
const boxes = () => [...host.querySelectorAll<HTMLInputElement>("input")];

it("starts with no access, resets editing on selection changes and only submits explicit grants", async () => {
  const allow = host.querySelectorAll("button")[1];
  expect(allow.disabled).toBe(true);
  expect(boxes().some(input => input.checked)).toBe(false);
  await click(boxes()[1]);
  expect(boxes()).toHaveLength(3);
  expect(host.textContent).toContain("团队笔记");
  await click(boxes()[0]);
  expect(boxes()[2].checked).toBe(false);
  expect(boxes()[3].checked).toBe(false);
  await click(boxes()[2]);
  await click(boxes()[3]);
  await click(boxes()[1]);
  expect(boxes()[2].checked).toBe(false);
  expect(boxes()[3].checked).toBe(false);
  await click(allow);
  expect(mocks.consent).toHaveBeenCalledWith({ userId: "user-a", request: "state=abc", approved: true,
    writableIds: [], notebookIds: ["a"], extendedRead: false }, expect.any(AbortSignal));
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
});

it("discards the selection when declining", async () => {
  await click(boxes()[0]);
  await click(boxes()[2]);
  await click(boxes()[3]);
  await click(host.querySelector("button")!);
  expect(mocks.consent).toHaveBeenCalledWith(expect.objectContaining({ approved: false, writableIds: [], notebookIds: [], extendedRead: false }), expect.any(AbortSignal));
});

it("offers optional expanded reads independently of writing and submits only explicit opt-in", async () => {
  expect(boxes()[2].disabled).toBe(true);
  await click(boxes()[1]); // team notebook, read-only
  expect(boxes()).toHaveLength(3);
  expect(boxes()[2].checked).toBe(false);
  await click(boxes()[2]);
  await click(host.querySelectorAll("button")[1]);
  expect(mocks.consent).toHaveBeenCalledWith(expect.objectContaining({
    approved: true, notebookIds: ["b"], writableIds: [], extendedRead: true,
  }), expect.any(AbortSignal));
});
