import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getCurrentWorkspace } from "@/lib/api.impl";
import { setServerTransportEndpoint } from "@/lib/serverEndpointState";
import { getResolvedApiBaseUrl } from "@/lib/serverUrl";
import DesktopTaskWidgetEntry from "../tasks/DesktopTaskWidgetEntry";

const mocks = vi.hoisted(() => ({
  bridge: {
    getState: vi.fn(),
    close: vi.fn().mockResolvedValue({ ok: true }),
  },
  i18n: { changeLanguage: vi.fn() },
  realtime: { connect: vi.fn(), disconnect: vi.fn() },
}));

vi.mock("@/lib/api.impl", () => ({
  getServerUrl: () => localStorage.getItem("nowen-server-url"),
  getCurrentWorkspace: () => localStorage.getItem("nowen-current-workspace") || "personal",
  SERVER_URL_CHANGED_EVENT: "nowen:server-url-changed",
}));
vi.mock("@/lib/desktopBridge", () => ({ getDesktopTaskWidgetBridge: () => mocks.bridge }));
vi.mock("@/lib/desktopNativeHttpBridge", () => ({ installDesktopNativeHttpBridge: vi.fn() }));
vi.mock("@/lib/realtime", () => ({ realtime: mocks.realtime }));
vi.mock("@/lib/ugreenRemoteAccess", () => ({ installUgreenCredentialedFetch: vi.fn() }));
vi.mock("react-i18next", () => ({ initReactI18next: { type: "3rdParty", init: () => undefined }, useTranslation: () => ({ t: (key: string) => key, i18n: mocks.i18n }) }));
vi.mock("../tasks/DesktopTaskWidget", () => ({
  default: function WidgetProbe() {
    const [workspace] = useState(getCurrentWorkspace);
    return <div>Mounted in {workspace}</div>;
  },
}));

function token(userId: string, iat: number) {
  return `head.${btoa(JSON.stringify({ userId, jti: `session-${userId}`, tver: 1, iat }))}.signature`;
}

function changeStorage(key: string, value: string) {
  const previous = localStorage.getItem(key);
  localStorage.setItem(key, value);
  window.dispatchEvent(new StorageEvent("storage", { key, oldValue: previous, newValue: value }));
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem("nowen-server-url", "http://127.0.0.1:4567");
  localStorage.setItem("nowen-token", token("first-user", 1));
  mocks.bridge.getState.mockResolvedValue({ ok: true, alwaysOnTop: true, apiBaseUrl: "http://127.0.0.1:4567/api" });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  setServerTransportEndpoint("", "");
  vi.unstubAllGlobals();
});

it("DCC-006: remounts desktop tasks for a new workspace and closes on account change", async () => {
  await act(async () => root.render(<DesktopTaskWidgetEntry />));
  expect(container.textContent).toBe("Mounted in personal");

  await act(async () => changeStorage("nowen-token", token("first-user", 2)));
  expect(container.textContent).toBe("Mounted in personal");
  expect(mocks.bridge.close).not.toHaveBeenCalled();

  await act(async () => changeStorage("nowen-current-workspace", "team-space"));
  expect(container.textContent).toBe("Mounted in team-space");

  await act(async () => changeStorage("nowen-token", token("second-user", 3)));
  expect(container.textContent).toBe("tasks.desktopWidget.scopeChanged");
  expect(mocks.bridge.close).toHaveBeenCalledOnce();
  expect(mocks.realtime.disconnect).toHaveBeenCalledOnce();
});

it("DCC-006: never mounts tasks when the server changes while opening the widget", async () => {
  let resolveState!: (state: { ok: true; alwaysOnTop: boolean; apiBaseUrl: string }) => void;
  mocks.bridge.getState.mockReturnValue(new Promise((resolve) => { resolveState = resolve; }));
  await act(async () => root.render(<DesktopTaskWidgetEntry />));
  await act(async () => {
    changeStorage("nowen-server-url", "https://other.example");
    resolveState({ ok: true, alwaysOnTop: true, apiBaseUrl: "http://127.0.0.1:4567/api" });
  });

  expect(container.textContent).toBe("tasks.desktopWidget.scopeChanged");
  expect(mocks.bridge.close).toHaveBeenCalledOnce();
  expect(mocks.realtime.connect).not.toHaveBeenCalled();
});

it("uses the desktop window's active LAN route without replacing the configured server", async () => {
  const configuredServer = "https://nas.example/nowen";
  const lanApi = "http://192.168.1.10:3001/nowen/api";
  localStorage.setItem("nowen-server-url", configuredServer);
  mocks.bridge.getState.mockResolvedValue({ ok: true, alwaysOnTop: true, apiBaseUrl: lanApi });

  await act(async () => root.render(<DesktopTaskWidgetEntry />));

  expect(container.textContent).toBe("Mounted in personal");
  expect(getResolvedApiBaseUrl(configuredServer)).toBe(lanApi);
  expect(localStorage.getItem("nowen-server-url")).toBe(configuredServer);
});
