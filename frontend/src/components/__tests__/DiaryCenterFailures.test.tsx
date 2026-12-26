import i18n from "@/i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ timeline: vi.fn(), post: vi.fn(), remove: vi.fn(), error: vi.fn() }));
vi.mock("@/store/AppContext", () => ({ useApp: () => ({ state: { user: { id: "user-1", username: "测试" } } }), useAppActions: () => ({}) }));
vi.mock("@/lib/api", () => ({
  getBaseUrl: () => "/api",
  getCurrentWorkspace: () => "personal",
  api: {
    getDiaryTimeline: mocks.timeline, postDiary: mocks.post, deleteDiary: mocks.remove,
    getDiaryStats: async () => ({ total: 0 }), diaryImages: { limits: async () => ({}) },
  },
}));
vi.mock("@/lib/toast", async (original) => ({ ...await original<typeof import("@/lib/toast")>(), toast: { error: mocks.error, success: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/attachmentUploadPolicy", () => ({ loadAttachmentUploadPolicy: async () => null, validateAttachmentSize: () => ({ ok: true }) }));
vi.mock("@/components/diary/DiarySidebar", () => ({ default: () => null }));
vi.mock("@/components/diary/SayMarkdownContent", () => ({ default: ({ content }: { content: string }) => <p>{content}</p> }));

import DiaryCenter from "../DiaryCenterImpl";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const item = { id: "say-1", userId: "user-1", contentText: "存着的说说", mood: "", images: [], media: [], attachments: [], createdAt: "2026-12-01 08:00:00" };
const page = (items: unknown[]) => ({ items, hasMore: false, nextCursor: null });

describe("说说读写失败时", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    localStorage.clear();
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    mocks.timeline.mockResolvedValue(page([item]));
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const open = () => act(async () => { root.render(<DiaryCenter />); });
  const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((entry) => entry.textContent?.includes(text));

  it("没加载到时说明原因并能重试，不说成还没写过", async () => {
    mocks.timeline.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await open();
    expect(host.textContent).toContain("加载失败");
    expect(host.textContent).toContain("暂时无法连接服务器");
    expect(host.textContent).not.toContain(i18n.t("diary.empty"));
    await act(async () => button("重试")!.click());
    expect(host.textContent).toContain("存着的说说");
    expect(host.textContent).not.toContain("加载失败");
  });

  it("没发出去时说明原因，写好的字还在", async () => {
    mocks.post.mockRejectedValueOnce(new Error("网络连接已断开"));
    await open();
    const field = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "刚写的说说");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })); });
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.error).toHaveBeenCalledWith("网络连接已断开");
    expect(field.value).toBe("刚写的说说");
  });

  it("开着搜索时发布，刷新后还是搜索的结果", async () => {
    mocks.post.mockResolvedValue(item);
    await open();
    const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await type(host.querySelector<HTMLInputElement>(`input[placeholder="${i18n.t("diary.searchPlaceholder")}"]`)!, "关键词");
    // 搜索框停手 300 毫秒后才去查
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(mocks.timeline.mock.lastCall?.[2]).toMatchObject({ q: "关键词" });
    const before = mocks.timeline.mock.calls.length;
    const field = host.querySelector("textarea")!;
    await type(field, "刚写的说说");
    await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })); });
    expect(mocks.timeline.mock.calls.length).toBeGreaterThan(before);
    expect(mocks.timeline.mock.lastCall?.[2]).toMatchObject({ q: "关键词" });
  });
});
