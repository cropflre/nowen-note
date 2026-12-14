// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createTaskWidgetProjection, listenForMobileTaskWidgetOpen } from "../mobileTaskWidget";
import { clearMobileTaskWidgetOnLogout, registerMobileTaskWidgetClear } from "../mobileTaskWidgetEvents";

const native = vi.hoisted(() => ({
  addListener: vi.fn(),
  takeOpenRequest: vi.fn(),
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isPluginAvailable: () => true },
  registerPlugin: () => native,
}));
vi.mock("@capacitor/app", () => ({ App: {} }));
vi.mock("@/i18n", () => ({ default: {} }));
vi.mock("../api.impl", () => ({ SERVER_URL_CHANGED_EVENT: "server-changed" }));
vi.mock("../mobileLocalFirstRuntime", () => ({ readMobileTaskWidgetRows: vi.fn() }));
vi.mock("../mobileLocalMode", () => ({ isAndroidNativeRuntime: () => true }));

describe("mobile task widget", () => {
  it("waits for native clearing and rejects a delayed read from the logged-out account (DCC-006)", async () => {
    let completeRead!: (value: string) => void;
    let completeClear!: () => void;
    const read = () => new Promise<string>((resolve) => { completeRead = resolve; });
    const publish = vi.fn(() => new Promise<void>((resolve) => { completeClear = resolve; }));
    const projection = createTaskWidgetProjection(read, publish);
    registerMobileTaskWidgetClear(projection.clear);

    const oldRefresh = projection.refresh();
    const cleared = vi.fn();
    const logout = clearMobileTaskWidgetOnLogout().then(cleared);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith(""));
    expect(cleared).not.toHaveBeenCalled();
    completeRead('["旧账号待办"]');
    completeClear();

    await Promise.all([oldRefresh, logout]);
    expect(cleared).toHaveBeenCalledOnce();
    expect(publish.mock.calls).toEqual([[""]]);
  });

  it("consumes cold-start and foreground widget requests once each", async () => {
    let signalOpen!: () => void;
    const remove = vi.fn();
    native.addListener.mockImplementation(async (_event, listener) => {
      signalOpen = listener;
      return { remove };
    });
    native.takeOpenRequest.mockResolvedValue({ pending: false })
      .mockResolvedValueOnce({ pending: true });
    const open = vi.fn();
    const stop = listenForMobileTaskWidgetOpen(open);
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));

    native.takeOpenRequest.mockResolvedValueOnce({ pending: true });
    signalOpen();
    signalOpen();
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    stop();
    await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
  });
});
