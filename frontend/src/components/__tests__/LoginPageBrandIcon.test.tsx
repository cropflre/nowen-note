import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";

vi.mock("@/hooks/useSiteSettings", () => ({
  useSiteSettings: () => ({
    siteConfig: { title: "Nowen Note", favicon: "", icpBeian: "" },
    loaded: true,
    updateSiteConfig: vi.fn(),
    updatePublicWebOrigin: vi.fn(),
  }),
}));

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    fetchRegisterConfig: vi.fn().mockResolvedValue({ allowRegistration: true, hasUsers: true }),
    getServerUrl: vi.fn(() => ""),
  };
});

import LoginPage from "@/components/LoginPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("LoginPage brand icon on nested routes", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    window.history.replaceState({}, "", "/notes/929fcdee-45ae-4e4b-9731-5540f03efcc2");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    window.history.replaceState({}, "", "/");
  });

  it("does not use a relative ./nowen-note-icon.svg path that breaks on /notes/:id", async () => {
    await act(async () => {
      root.render(<LoginPage onLogin={vi.fn()} />);
    });
    const img = host.querySelector("img") as HTMLImageElement | null;
    expect(img).not.toBeNull();
    const rawSrc = img!.getAttribute("src") || "";
    expect(rawSrc).not.toBe("./nowen-note-icon.svg");
    expect(rawSrc.startsWith("./")).toBe(false);
  });
});
