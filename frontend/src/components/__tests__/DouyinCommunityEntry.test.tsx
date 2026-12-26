import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DouyinCommunityEntry from "../settings/DouyinCommunityEntry";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Douyin community scan card", () => {
  let root: Root;
  let host: HTMLDivElement;
  let button: HTMLButtonElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root.render(<DouyinCommunityEntry />));
    button = host.querySelector("button")!;
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });
  it("only displays the original QR crop on click, and toggles it closed", () => {
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    act(() => button.click());
    const card = document.querySelector('[role="dialog"]')!;
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(card.textContent).toContain("NowenLabs");
    expect(card.querySelector("svg")?.getAttribute("viewBox")).toBe("160 200 805 805");
    expect(card.querySelector("image")?.getAttribute("href")).toContain("nowen-lab-douyin.png");
    act(() => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it("closes on Escape or a click outside", () => {
    act(() => button.click());
    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(button);
    act(() => button.click());
    act(() => document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it("ships the complete source image rather than a regenerated code", () => {
    const bytes = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../assets/community/nowen-lab-douyin.png"));
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(bytes.readUInt32BE(16)).toBe(1125);
    expect(bytes.readUInt32BE(20)).toBe(1680);
  });
});
