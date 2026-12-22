// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ hidden: ["notifications"] as string[], load: vi.fn() }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: { hiddenNavigationModules: state.hidden } }) }));

import "@/i18n";
import { BUILTIN_MODULES } from "@/lib/builtinModules";
import { OPEN_NOTIFICATIONS_EVENT } from "@/lib/workspaceIssueNavigation";
import NotificationCenterHost from "../NotificationCenterHost";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const render = () => act(async () => root.render(<NotificationCenterHost onUnreadChange={() => {}} onOpenIssue={() => {}} />));

beforeEach(() => {
  state.load.mockReset().mockResolvedValue({ default: ({ defaultOpen }: { defaultOpen: boolean }) => <p data-center={String(defaultOpen)} /> });
  BUILTIN_MODULES.notifications.load = state.load;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it("downloads nothing while the sidebar entry is hidden, and opens on the first request", async () => {
  state.hidden = ["notifications"];
  await render();
  expect(state.load).not.toHaveBeenCalled();
  await act(async () => { window.dispatchEvent(new Event(OPEN_NOTIFICATIONS_EVENT)); });
  expect(document.querySelector("[data-center]")?.getAttribute("data-center")).toBe("true");
});

it("loads closed for the unread badge while the sidebar entry is shown", async () => {
  state.hidden = [];
  await render();
  expect(document.querySelector("[data-center]")?.getAttribute("data-center")).toBe("false");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
