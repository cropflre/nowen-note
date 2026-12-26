import { beforeEach, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { importWeChatArticleIntoKnowledgeTree as importArticle } from "../knowledgeTreeImport";

const mocks = vi.hoisted(() => ({
  prompt: vi.fn(), urlImport: vi.fn(), getNote: vi.fn(), move: vi.fn(), saveHtml: vi.fn(),
  workspace: vi.fn(() => "personal"), local: vi.fn(() => false),
}));
vi.mock("@/components/ui/confirm", () => ({ prompt: mocks.prompt }));
vi.mock("@/lib/mobileLocalMode", () => ({ isMobileLocalMode: mocks.local }));
vi.mock("@/lib/api", () => ({ api: mocks, getCurrentWorkspace: mocks.workspace }));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: mocks }));
vi.mock("@/lib/knowledgeTreeMarkdownDrop", () => ({ importHtmlFileIntoKnowledgeTree: mocks.saveHtml }));
vi.mock("@/lib/toast", () => ({ toast: { info: vi.fn(), dismiss: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/pluginApi", () => ({ PLUGIN_CONTRIBUTIONS_CHANGED_EVENT: "plugins" }));

const url = "https://mp.weixin.qq.com/s/public";
const root = { parent: null, nodes: [], fallbackNotebookId: null };
const target = { ...root, parent: { id: "note:parent" } as Parameters<typeof importArticle>[0]["parent"], fallbackNotebookId: "unused" };
const unavailable = Object.assign(new Error("访问验证"), { code: "WECHAT_ARTICLE_UNAVAILABLE" });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.workspace.mockReturnValue("personal");
  mocks.prompt.mockResolvedValueOnce("分享 " + url + "?key=private");
});

it("没有普通笔记本时从加号直接导入根目录，无需二次移动 (DCC-002)", async () => {
  mocks.urlImport.mockResolvedValueOnce({ noteId: "saved", parentId: null, images: { failed: 0 } });
  mocks.getNote.mockResolvedValueOnce({ id: "saved" });
  expect(await importArticle(root)).toEqual({ id: "saved" });
  expect(mocks.urlImport).toHaveBeenCalledWith(url, undefined, null);
  expect(mocks.move).not.toHaveBeenCalled();
});

it("微信验证时粘贴的正文按纯文本保存到原父节点，保留来源 (DCC-002)", async () => {
  mocks.urlImport.mockRejectedValueOnce(unavailable);
  mocks.prompt.mockResolvedValueOnce("标题\n<脚本> & <img src=x>");
  mocks.saveHtml.mockResolvedValueOnce({ id: "pasted" });
  expect(await importArticle(target)).toEqual({ id: "pasted" });
  const [file, parent] = mocks.saveHtml.mock.calls[0];
  expect(parent).toBe("note:parent");
  const html = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(file);
  });
  expect(html).toContain(url);
  expect(html).toContain("&lt;img src=x&gt;");
  expect(html).not.toContain("private");
});

it("取消验证恢复时不创建笔记", async () => {
  mocks.urlImport.mockRejectedValueOnce(unavailable);
  mocks.prompt.mockResolvedValueOnce(null);
  expect(await importArticle(target)).toBeNull();
  expect(mocks.saveHtml).not.toHaveBeenCalled();
});

it("无权限时不转入手动导入", async () => {
  mocks.urlImport.mockRejectedValueOnce(new Error("无权导入"));
  await expect(importArticle(target)).rejects.toThrow("无权导入");
  expect(mocks.prompt).toHaveBeenCalledTimes(1);
});

it("粘贴期间切换工作区时中止保存 (DCC-006)", async () => {
  mocks.urlImport.mockRejectedValueOnce(unavailable);
  mocks.prompt.mockImplementationOnce(() => {
    mocks.workspace.mockReturnValue("another");
    return "正文";
  });
  await expect(importArticle(target)).rejects.toThrow(i18n.t("quickImport.articleScopeChanged"));
  expect(mocks.saveHtml).not.toHaveBeenCalled();
});

it("仅本机模式不向保留的账号发送文章链接", async () => {
  mocks.local.mockReturnValueOnce(true);
  await expect(importArticle(root)).rejects.toThrow(i18n.t("quickImport.articleNeedsServer"));
  expect(mocks.urlImport).not.toHaveBeenCalled();
});
