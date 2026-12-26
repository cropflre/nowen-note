import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tag } from "@/types";

const mocks = vi.hoisted(() => ({
  create: vi.fn(), attach: vi.fn(), detach: vi.fn(), error: vi.fn(), state: { tags: [] as unknown[] },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/store/AppContext", () => ({
  useApp: () => ({ state: mocks.state }),
  useAppActions: () => ({ setTags: vi.fn() }),
}));
vi.mock("@/lib/api", () => ({ api: {
  createTag: mocks.create, addTagToNote: mocks.attach, removeTagFromNote: mocks.detach, getTags: async () => [],
} }));
vi.mock("@/lib/toast", () => ({ toast: { error: mocks.error, info: vi.fn(), success: vi.fn() } }));
vi.mock("@/components/TagColorPicker", () => ({ default: () => null }));

import TagInput from "../TagInput";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const tag = { id: "tag-1", userId: "user-1", name: "已有标签", color: "#58a6ff", createdAt: "2026-10-08" } as Tag;

describe("标签没有存上时", () => {
  let host: HTMLDivElement;
  let root: Root;
  const changed = vi.fn();

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<TagInput noteId="note-1" noteTags={[tag]} onTagsChange={changed} />));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("说明原因，刚打的标签名留在输入框里", async () => {
    mocks.create.mockRejectedValueOnce(new Error("无权修改这篇笔记"));
    if (!host.querySelector("input")) {
      await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="tags.addTagPlaceholder"]')!.click());
    }
    const input = host.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "新标签");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(mocks.error).toHaveBeenCalledWith("无权修改这篇笔记");
    expect(host.querySelector("input")!.value).toBe("新标签");
    expect(changed).not.toHaveBeenCalled();
  });

  it("去掉标签失败时标签还在，并说明原因", async () => {
    mocks.detach.mockRejectedValueOnce(new Error("网络连接已断开"));
    const remove = [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => /remove|移除/i.test(`${item.title}${item.getAttribute("aria-label")}`));
    await act(async () => remove!.click());
    expect(mocks.detach).toHaveBeenCalledWith("note-1", "tag-1");
    expect(mocks.error).toHaveBeenCalledWith("网络连接已断开");
    expect(host.textContent).toContain("已有标签");
    expect(changed).not.toHaveBeenCalled();
  });
});
