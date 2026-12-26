import i18n from "@/i18n";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useSiteSettings", () => ({
  useSiteSettings: () => ({ siteConfig: { shareFooterText: "", sharePageWidth: "standard", shareBannerEnabled: false, shareBannerImage: "" } }),
}));
vi.mock("@/components/TiptapEditor", () => ({
  default: ({ onUpdate }: { onUpdate: (data: unknown) => void }) => (
    <button type="button" data-save="" onClick={() => onUpdate({ title: "新标题", content: "新正文", contentText: "新正文" })}>保存笔记</button>
  ),
}));
vi.mock("@/components/SharedMindMapPreview", () => ({
  default: ({ editable, onSave }: { editable?: boolean; onSave?: (data: unknown) => void }) => (
    editable ? <button type="button" data-save="" onClick={() => onSave?.({ title: "新标题", mindmapData: "{}" })}>保存导图</button> : null
  ),
}));

import SharedNoteView from "../SharedNoteView";

const reactEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
reactEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

/** 从点“开始编辑”到发出保存请求走一遍，只替换编辑器本身和网络。 */
describe("分享页保存时带的登录令牌", () => {
  let host: HTMLDivElement;
  let root: Root;
  let saves: Headers[];
  let permission: string;
  let resource: Record<string, unknown>;

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    localStorage.clear();
    localStorage.setItem("nowen-token", "login-token");
    localStorage.setItem("nowen-guest-name", "访客昵称");
    saves = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "https://nas.example").pathname;
      if (init?.method === "PUT") {
        saves.push(new Headers(init.headers));
        return new Response(JSON.stringify({ title: "新标题", version: 2, updatedAt: "2026-12-23T00:00:00Z" }));
      }
      if (path.endsWith("/me")) return new Response(JSON.stringify({ id: "visitor", username: "visitor" }));
      if (path.endsWith("/comments")) return new Response("[]");
      if (path.endsWith("/content")) {
        return new Response(JSON.stringify({ title: "标题", content: "正文", contentText: "正文", contentFormat: "tiptap-json", version: 1, permission, updatedAt: "2026-12-22T00:00:00Z", ownerId: "owner", ...resource }));
      }
      return new Response(JSON.stringify({ id: "share-1", noteTitle: "标题", permission, needPassword: false }));
    }));
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it.each([
    ["笔记", "edit_auth", {}, "login-token"],
    ["笔记", "edit", {}, null],
    ["思维导图", "edit_auth", { resourceType: "mindmap", mindmapData: "{}" }, "login-token"],
    ["思维导图", "edit", { resourceType: "mindmap", mindmapData: "{}" }, null],
  ])("%s %s", { timeout: 15_000 }, async (_label, sharePermission, extra, expected) => {
    permission = sharePermission;
    resource = extra;
    await act(async () => { root.render(<SharedNoteView shareToken="test-token" />); });
    const start = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("开始编辑"))!;
    // 编辑器按需加载，加载完成的时机不在 act 里。
    reactEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
    start.click();
    await vi.waitFor(() => expect(host.querySelector("[data-save]")).not.toBeNull(), { timeout: 10_000 });
    reactEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-save]")!.click(); });
    expect(saves.map((headers) => headers.get("X-Login-Token"))).toEqual([expected]);
  });
});
