import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "@/components/ThemeProvider";
import ThemeToggle from "@/components/ThemeToggle";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ThemeProvider (React 19 compatibility)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    document.documentElement.style.colorScheme = "";
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("renders without injecting a <script> tag into the React tree", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <ThemeToggle />
          </ThemeProvider>,
        );
      });
      expect(host.querySelector("script")).toBeNull();
      const scriptWarnings = errorSpy.mock.calls.filter((args) =>
        args.some((arg) => typeof arg === "string" && arg.includes("Encountered a script tag")),
      );
      expect(scriptWarnings).toHaveLength(0);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("switches between light, dark, and system themes and persists to storage", async () => {
    await act(async () => {
      root.render(
        <ThemeProvider>
          <ThemeProvider>
            <ThemeToggle />
          </ThemeProvider>
        </ThemeProvider>,
      );
    });
    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    const darkButton = host.querySelector('button[aria-label="theme.dark"]') as HTMLButtonElement;
    expect(darkButton).not.toBeNull();
    await act(async () => darkButton.click());
    expect(localStorage.getItem("nowen-note-theme")).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.classList.contains("light")).toBe(false);

    const systemButton = host.querySelector('button[aria-label="theme.system"]') as HTMLButtonElement;
    await act(async () => systemButton.click());
    expect(localStorage.getItem("nowen-note-theme")).toBe("system");
    expect(document.documentElement.classList.contains("light")).toBe(true);
  });
});
