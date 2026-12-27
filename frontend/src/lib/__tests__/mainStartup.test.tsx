// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const gates = vi.hoisted(() => {
  const gate = () => {
    let open!: () => void;
    const ready = new Promise<void>((resolve) => { open = resolve; });
    return { ready, open: () => open() };
  };
  return { translations: gate(), noteCreation: gate() };
});

vi.mock("@/i18n", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/i18n")>(),
  appI18nReady: gates.translations.ready,
}));
vi.mock("@/lib/noteTransferRefreshBridge", async () => {
  await gates.noteCreation.ready;
  return {};
});
vi.mock("@/lib/coreRuntimeInstallers", () => ({ installCoreRuntime: () => {} }));
vi.mock("@/lib/imageNodeTransformBootstrap", () => ({}));
vi.mock("@/components/GlobalBridges", () => ({ default: () => null }));
vi.mock("@/components/tasks/DesktopTaskWidgetEntry", () => ({ default: () => <p>task window</p> }));
vi.mock("@/App", () => ({ default: () => <p>workspace</p> }));

let root: HTMLElement;
beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { headers: { "Content-Type": "application/json" } })));
  document.body.innerHTML = '<div id="root"></div>';
  root = document.getElementById("root")!;
});
afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
  document.body.innerHTML = "";
});

/** What is on screen after at most a second, "" when nothing was drawn. */
const drawnWithinASecond = () => vi.waitFor(() => {
  if (!root.textContent) throw new Error("still empty");
  return root.textContent;
}, { timeout: 1000 }).catch(() => "");

it("draws the desktop task window only after the translations have loaded", async () => {
  vi.stubGlobal("nowenDesktop", { isDesktop: true, taskWidget: { getState: vi.fn() } });
  history.replaceState(null, "", "/?nowenWindow=tasks");
  await import("@/main");
  expect(await drawnWithinASecond()).toBe("");

  gates.translations.open();
  expect(await drawnWithinASecond()).toContain("task window");
});

it("opens the workspace only after creating notes beside root documents is safe", async () => {
  gates.translations.open();
  await import("@/main");
  expect(await drawnWithinASecond()).toBe("");

  gates.noteCreation.open();
  expect(await drawnWithinASecond()).toContain("workspace");
});
