import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { PersonalIntegrity } from "../settings/PersonalIntegrity";
const api = vi.hoisted(() => ({ runPersonalCheck: vi.fn(), retryFailedWrites: vi.fn() }));
vi.mock("@/lib/syncLocalApi", () => api);
vi.mock("@/lib/noteSaves", () => ({ allNoteSavesSettled: vi.fn() }));
vi.mock("@/lib/desktopSyncEvents", () => ({ notifyDesktopSyncChanged: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

test("DCC-006: personal repair requires preview, explicit confirmation and the same profile", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const reload = vi.fn();
  const mount = (id: string) => act(async () => {
    root.render(<PersonalIntegrity key={id} profileId={id} reload={reload} disabled={false} failed={1} />);
  });
  const click = (index: number) => act(async () => { host.querySelectorAll("button")[index].click(); });
  try {
    api.runPersonalCheck.mockResolvedValue({ token: "proof", repairable: 1, differences: { note: 1 } });
    await mount("one");
    await click(0);
    expect(api.runPersonalCheck).toHaveBeenCalledWith("one", expect.any(AbortSignal), undefined);
    expect(host.textContent).toContain("integrityWarning");
    await mount("two");
    expect(host.textContent).not.toContain("integrityApply");
    await click(1);
    expect(api.retryFailedWrites).toHaveBeenCalledWith("two", expect.any(AbortSignal));
    await click(0);
    api.runPersonalCheck.mockResolvedValue({ repaired: 1, backupId: "backup" });
    await click(2);
    expect(api.runPersonalCheck).toHaveBeenLastCalledWith("two", expect.any(AbortSignal), "proof");
    expect(host.textContent).toContain("integrityDone");
  } finally {
    act(() => root.unmount());
  }
});
