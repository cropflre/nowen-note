import i18n from "@/i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoteVersion } from "@/types";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";

const mocks = vi.hoisted(() => ({
  list: vi.fn(), open: vi.fn(), restore: vi.fn(), error: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api: {
  getNoteVersions: mocks.list, getNoteVersion: mocks.open, restoreNoteVersion: mocks.restore, clearNoteVersions: vi.fn(),
} }));
vi.mock("@/lib/toast", async (original) => ({ ...await original<typeof import("@/lib/toast")>(), toast: { error: mocks.error, success: vi.fn(), info: vi.fn() } }));
vi.mock("@/components/MarkdownPreview", () => ({ MarkdownPreview: ({ markdown }: { markdown: string }) => <div data-preview>{markdown}</div> }));

import VersionHistoryPanel from "../VersionHistoryPanel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const version = {
  id: "v-1", noteId: "note-1", userId: "user-1", title: "改之前的标题", version: 3, changeType: "edit",
  changeSummary: null, contentFormat: "markdown", content: "改之前的正文", createdAt: "2026-01-01 00:00:00",
} as unknown as NoteVersion;

describe("版本历史面板", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onClose = vi.fn();
  const onRestore = vi.fn();

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    vi.clearAllMocks();
    mocks.list.mockResolvedValue({ versions: [version], total: 1 });
    mocks.open.mockResolvedValue(version);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const screen = (narrow: boolean) => vi.stubGlobal("matchMedia", (query: string) => ({
    matches: narrow && query.includes("max-width: 639px"), addEventListener() {}, removeEventListener() {},
  }));
  const open = () => act(async () => {
    root.render(<VersionHistoryPanel noteId="note-1" noteTitle="笔记" onRestore={onRestore} onClose={onClose} />);
  });
  const press = (text: string) => act(async () => {
    const target = [...host.querySelectorAll<HTMLElement>("button")].find((item) => item.textContent?.includes(text));
    if (!target) throw new Error(`面板里没有「${text}」：${host.textContent}`);
    target.click();
  });
  const back = () => act(async () => { consumeMobileBack(); });

  it("没连上服务器时说明加载失败并能重试，不说成没有版本", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.list.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await open();
    expect(host.textContent).toContain("加载失败");
    expect(host.textContent).toContain("暂时无法连接服务器");
    expect(host.textContent).not.toContain("Failed to fetch");
    expect(host.textContent).not.toContain("暂无版本历史");
    await press("重试");
    expect(host.textContent).toContain("改之前的标题");
    expect(host.textContent).not.toContain("加载失败");
  });

  it("恢复不成时告诉用户原因，面板留着可以再试", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.restore.mockRejectedValueOnce(new Error("笔记已锁定"));
    await open();
    await press("改之前的标题");
    await press("恢复此版本");
    await press("确认恢复");
    expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining("笔记已锁定"));
    expect(onClose).not.toHaveBeenCalled();
    expect(onRestore).not.toHaveBeenCalled();
  });

  it("窄屏只显示一栏：看版本时返回键先回到列表，再按才关掉面板", async () => {
    screen(true);
    await open();
    await press("改之前的标题");
    expect(host.querySelector("[data-preview]")?.textContent).toBe("改之前的正文");
    await back();
    expect(host.querySelector("[data-preview]")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await back();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("宽屏两栏都在，返回键和 Esc 直接关掉面板", async () => {
    screen(false);
    await open();
    await press("改之前的标题");
    await back();
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })); });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
