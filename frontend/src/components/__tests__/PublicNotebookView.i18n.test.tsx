// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";

const mocks = vi.hoisted(() => ({
  getPublicIndex: vi.fn(),
  getPublicInfo: vi.fn(),
  getPublicTree: vi.fn(),
  getPublicResource: vi.fn(),
  getComments: vi.fn(),
}));

vi.mock("@/lib/notebookPublicationApi", () => ({ notebookPublicationApi: mocks }));
vi.mock("@/components/PublicKnowledgeResourceRenderer", () => ({
  default: ({ resource }: { resource: { title: string } }) =>
    createElement("div", { "data-rendered-title": resource.title }, resource.title),
}));

import PublicNotebookView from "@/components/PublicNotebookView";

const languages = ["zh-CN", "zh-TW", "en", "ja", "ko"] as const;
const expectedTitles = ["公共空间", "公共空間", "Public space", "公開スペース", "공개 공간"];

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Public space uses the selected language", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.setItem("nowen-token", "test-only");
    sessionStorage.clear();
    mocks.getPublicIndex.mockResolvedValue([]);
    mocks.getPublicInfo.mockResolvedValue({
      token: "public-token", notebookId: "notebook-root", name: "知识库原名",
      ownerUsername: "alice", ownerDisplayName: "原始发布者", accessMode: "public",
      permission: "read", allowDownload: false, allowComment: false, allowEdit: false,
      allowReshare: false, needSecret: false, secretLabel: null,
    });
    mocks.getPublicTree.mockResolvedValue({
      notebooks: [{ id: "notebook-root", parentId: null, name: "目录原名" }],
      notes: [],
      resources: [{ nodeId: "note:one", resourceType: "note", resourceId: "one", notebookId: "notebook-root", title: "文档原名", isPinned: 1 }],
    });
    mocks.getPublicResource.mockResolvedValue({
      nodeId: "note:one", resourceType: "note", resourceId: "one", notebookId: "notebook-root",
      title: "文档原名", content: "# demo", updatedAt: "2026-12-01 08:00:00",
      permission: "read", allowDownload: false, allowComment: false, allowEdit: false,
    });
    mocks.getComments.mockResolvedValue([]);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.removeItem("nowen-token");
  });

  it.each(languages.map((language, index) => [language, expectedTitles[index]] as const))(
    "renders localized empty public index in %s",
    async (language, title) => {
      await i18n.changeLanguage(language);
      await act(async () => root.render(createElement(PublicNotebookView)));
      expect(host.querySelector("h1")?.textContent).toBe(title);
      expect(host.textContent).toContain(i18n.t("publicNotebook.subtitle"));
      expect(host.textContent).toContain(i18n.t("publicNotebook.backToWorkspace"));
      expect(host.textContent).toContain(i18n.t("publicNotebook.emptyTitle"));
      expect(host.textContent).toContain(i18n.t("publicNotebook.emptyDescription"));
      if (language === "en") expect(host.textContent).not.toMatch(/\p{Script=Han}/u);
    },
  );

  it("switches languages without refetching or altering published notebook names", async () => {
    await i18n.changeLanguage("zh-CN");
    mocks.getPublicIndex.mockResolvedValue([{
      token: "public-token", name: "知识库原名", ownerUsername: "alice",
      ownerDisplayName: "原始发布者", permission: "write",
    }]);
    await act(async () => root.render(createElement(PublicNotebookView)));
    await act(async () => { await i18n.changeLanguage("en"); });
    expect(host.textContent).toContain("Public space");
    expect(host.textContent).toContain("知识库原名");
    expect(host.textContent).toContain("Published by 原始发布者");
    expect(host.textContent).toContain("Editable after sign-in");
    expect(mocks.getPublicIndex).toHaveBeenCalledTimes(1);
  });

  it.each(languages)("renders localized reading chrome in %s without translating user content", async (language) => {
    await i18n.changeLanguage(language);
    await act(async () => root.render(createElement(PublicNotebookView, { token: "public-token" })));
    expect(host.textContent).toContain("知识库原名");
    expect(host.textContent).toContain("目录原名");
    expect(host.textContent).toContain("文档原名");
    expect(host.textContent).toContain(i18n.t("publicNotebook.joinShared"));
    expect(host.textContent).toContain(i18n.t("publicNotebook.published"));
    expect(host.textContent).toContain(i18n.t("publicNotebook.downloadDisabled"));
    expect(host.textContent).toContain(i18n.t("publicNotebook.outline"));
    expect(host.querySelector("[data-public-resource-pinned]")?.getAttribute("aria-label")).toBe(i18n.t("publicNotebook.pinned"));
    expect(host.querySelector("aside input")?.getAttribute("placeholder")).toBe(i18n.t("publicNotebook.searchPlaceholder"));
    expect(mocks.getComments).not.toHaveBeenCalled();
  });

  it.each(["code", "password"] as const)("localizes the %s gate rather than showing server-language labels", async (accessMode) => {
    await i18n.changeLanguage("en");
    mocks.getPublicInfo.mockResolvedValue({
      name: "Knowledge base", accessMode, needSecret: true, secretLabel: accessMode === "code" ? "访问码" : "密码",
    });
    mocks.getPublicTree.mockRejectedValue({ status: 401, code: "PUBLICATION_SECRET_REQUIRED" });
    await act(async () => root.render(createElement(PublicNotebookView, { token: "public-token" })));
    expect(host.textContent).toContain(accessMode === "code" ? "Enter the access code to browse folders and content." : "Enter the password to browse folders and content.");
    expect(host.textContent).toContain("Verify and enter");
    expect(host.textContent).not.toMatch(/\p{Script=Han}/u);
    expect(host.querySelector("input")?.getAttribute("placeholder")).toBe(accessMode === "code" ? "Enter access code" : "Enter access password");
  });

  it("localizes public errors from server codes without displaying raw diagnostics", async () => {
    await i18n.changeLanguage("en");
    mocks.getPublicInfo.mockRejectedValue({ status: 410, code: "PUBLICATION_EXPIRED", message: "发布链接已过期" });
    await act(async () => root.render(createElement(PublicNotebookView, { token: "public-token" })));
    expect(host.textContent).toContain("Publication link expired");
    expect(host.textContent).not.toContain("发布链接已过期");
    expect(host.textContent).toContain("Back to public space");
  });
});
