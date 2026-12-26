import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import AuthorStoryModal from "@/components/AuthorStoryModal";
import WhatsNewModal from "@/components/WhatsNewModal";
import changelog from "../../../public/changelog.json";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// 桌面端的页面从 file:// 打开，按网址取不到应用自带的文件；断网的手机和网页也一样。
describe("documents shipped with the app", () => {
  let host: HTMLDivElement;
  let root: Root;
  const show = async (element: ReactElement, language: string) => {
    await act(async () => { await i18n.changeLanguage(language); root.render(element); });
  };
  const text = () => document.querySelector(".author-story-content")?.textContent ?? "";

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    vi.stubGlobal("__APP_VERSION__", changelog.entries[0].version);
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => { root.unmount(); await i18n.changeLanguage("zh-CN"); });
    host.remove();
    vi.unstubAllGlobals();
  });

  it("shows the release notes without asking a server for them", async () => {
    await show(<WhatsNewModal open onClose={() => {}} />, "zh-CN");
    const [latest] = changelog.entries;
    const heading = latest.body.match(/^### (.+)$/m)![1];
    await vi.waitFor(() => expect(document.body.textContent).toContain(heading));
    expect(document.body.textContent).toContain(latest.version);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows the author's letter in the current language", async () => {
    const letter = <AuthorStoryModal open onClose={() => {}} />;
    await show(letter, "zh-CN");
    await vi.waitFor(() => expect(text()).toMatch(/^作者感言：/));

    await show(letter, "en");
    await vi.waitFor(() => expect(text()).toMatch(/^Author's Note: /));
    expect(fetch).not.toHaveBeenCalled();
  });
});
