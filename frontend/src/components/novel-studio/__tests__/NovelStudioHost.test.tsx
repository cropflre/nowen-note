// @vitest-environment jsdom
import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  getAccessToken: vi.fn(),
  isMobileLocalMode: vi.fn(),
}));

vi.mock("@/lib/authSession", () => ({
  getAccessToken: mocks.getAccessToken,
  fetchWithAuthRefresh: vi.fn(),
}));
vi.mock("@/lib/mobileLocalMode", () => ({
  isMobileLocalMode: mocks.isMobileLocalMode,
}));
vi.mock("@/lib/pluginApi", () => ({
  NOVEL_STUDIO_PLUGIN_ID: "nowenlab.novel-studio",
  PLUGIN_CONTRIBUTIONS_CHANGED_EVENT: "nowen:plugin-contributions-changed",
  pluginApi: {
    list: mocks.list,
  },
}));

import { NovelStudioHost, useNovelStudioHost } from "../NovelStudioHost";

function StatusProbe() {
  const host = useNovelStudioHost();
  return (
    <div>
      <span data-testid="available">{String(host?.available ?? false)}</span>
      <span data-testid="open">{String(host?.open ?? false)}</span>
      <button type="button" onClick={() => host?.setOpen(true)}>open</button>
    </div>
  );
}

describe("NovelStudioHost plugin availability gate", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAccessToken.mockReturnValue("token-1");
    mocks.isMobileLocalMode.mockReturnValue(false);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("stays hidden when nowenlab.novel-studio is not installed and activates live after installation", async () => {
    mocks.list.mockResolvedValue([]);

    await act(async () => {
      root.render(
        <NovelStudioHost>
          <StatusProbe />
        </NovelStudioHost>,
      );
    });

    expect(container.querySelector('[data-testid="available"]')?.textContent).toBe("false");
    await act(async () => {
      container.querySelector("button")?.click();
    });
    expect(container.querySelector('[data-testid="open"]')?.textContent).toBe("false");

    // Simulate plugin install & enable event
    mocks.list.mockResolvedValue([{ id: "nowenlab.novel-studio", status: "enabled" }]);
    await act(async () => {
      window.dispatchEvent(new Event("nowen:plugin-contributions-changed"));
    });

    expect(container.querySelector('[data-testid="available"]')?.textContent).toBe("true");
    await act(async () => {
      container.querySelector("button")?.click();
    });
    expect(container.querySelector('[data-testid="open"]')?.textContent).toBe("true");

    // Simulate plugin disable / uninstall -> automatically closes and hides
    mocks.list.mockResolvedValue([{ id: "nowenlab.novel-studio", status: "disabled" }]);
    await act(async () => {
      window.dispatchEvent(new Event("nowen:plugin-contributions-changed"));
    });

    expect(container.querySelector('[data-testid="available"]')?.textContent).toBe("false");
    expect(container.querySelector('[data-testid="open"]')?.textContent).toBe("false");
  });
});
