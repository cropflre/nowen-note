import { describe, expect, it } from "vitest";
import { getPortalHostKey, removeOwnedPortalHostSafely } from "../safePortalHost";

describe("safePortalHost", () => {
  it("returns a stable unique key per host DOM instance", () => {
    const first = document.createElement("div");
    const second = document.createElement("div");

    expect(getPortalHostKey(first)).toBe(getPortalHostKey(first));
    expect(getPortalHostKey(first)).not.toBe(getPortalHostKey(second));
  });

  it("defers removing an owned portal host until a microtask and only when empty", async () => {
    const parent = document.createElement("div");
    const emptyHost = document.createElement("div");
    const occupiedHost = document.createElement("div");
    occupiedHost.appendChild(document.createElement("span"));
    parent.append(emptyHost, occupiedHost);
    document.body.appendChild(parent);

    try {
      removeOwnedPortalHostSafely(emptyHost);
      removeOwnedPortalHostSafely(occupiedHost);

      // 同步阶段不立即移除，留给 React 先完成当前 commitDeletionEffects。
      expect(emptyHost.isConnected).toBe(true);
      expect(occupiedHost.isConnected).toBe(true);

      await Promise.resolve();

      expect(emptyHost.isConnected).toBe(false);
      expect(occupiedHost.isConnected).toBe(true);
    } finally {
      parent.remove();
    }
  });
});
