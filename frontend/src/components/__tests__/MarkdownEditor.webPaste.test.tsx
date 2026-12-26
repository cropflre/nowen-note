// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";
import type { NoteEditorHandle } from "@/components/editors/types";

const mocks = vi.hoisted(() => ({
  upload: vi.fn(),
  importRemoteImage: vi.fn(),
  extractRtf: vi.fn(),
  choose: vi.fn(),
  error: vi.fn(),
  info: vi.fn(() => 1),
  success: vi.fn(),
  warning: vi.fn(),
  dismiss: vi.fn(),
  remoteImagePasteMode: "localize" as "localize" | "ask" | "keep-remote",
  viewMode: "source",
  t: (key: string) => key,
  i18n: { language: "zh-CN", on: () => {}, off: () => {} },
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init() {} },
  useTranslation: () => ({ t: mocks.t, i18n: mocks.i18n }),
}));
vi.mock("@/lib/api", () => ({
  api: {
    attachments: {
      upload: mocks.upload,
      importRemoteImage: mocks.importRemoteImage,
    },
  },
  getServerUrl: () => "",
  getCurrentWorkspace: () => null,
}));
vi.mock("@/lib/rtfImageWorkerClient", () => ({
  extractRtfImagesAsync: mocks.extractRtf,
}));
vi.mock("@/components/ui/confirm", () => ({
  choose: mocks.choose,
}));
vi.mock("@/lib/toast", () => ({
  toast: {
    error: mocks.error,
    info: mocks.info,
    success: mocks.success,
    warning: mocks.warning,
    dismiss: mocks.dismiss,
  },
}));
vi.mock("@/hooks/useUserPreferences", () => ({
  useUserPreferences: () => ({
    prefs: {
      markdownDefaultViewMode: mocks.viewMode,
      remoteImagePasteMode: mocks.remoteImagePasteMode,
    },
  }),
}));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("@/components/MarkdownPreview", () => ({ MarkdownPreview: () => null }));
vi.mock("@/components/AttachmentLibraryPicker", () => ({ default: () => null }));
vi.mock("@/components/NoteLinkExtension", () => ({ NoteLinkMenu: () => null }));
vi.mock("@/components/TagInput", () => ({ default: () => null }));

import MarkdownEditor from "../MarkdownEditorImpl";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const baseNote: Note = {
  id: "md-paste-note",
  userId: "owner",
  notebookId: "book",
  workspaceId: null,
  title: "Markdown",
  content: "",
  contentText: "",
  contentFormat: "markdown",
  isPinned: 0,
  isFavorite: 0,
  isLocked: 0,
  isArchived: 0,
  isTrashed: 0,
  trashedAt: null,
  version: 1,
  sortOrder: 0,
  createdAt: "",
  updatedAt: "",
};

const ARTICLE_HTML = `
  <p>前几天老张一如既往打开自己的 PS 出现了弹窗，提示如图：</p>
  <figure><a href="https://images.laoliang.net/uploads/2026/11/a.jpg"><img width="1024" src="https://images.laoliang.net/uploads/2026/11/a.jpg" alt="弹窗图1"></a></figure>
  <p>近期，越来越多小伙伴反馈。</p>
  <figure><img src="https://images.laoliang.net/uploads/2026/11/b.jpg" alt="弹窗图2"></figure>
  <h2>弹窗提示说明</h2>
  <ol>
    <li>去官方购买正版</li>
    <li>防火墙禁止联网</li>
  </ol>
`;
const ARTICLE_PLAIN = "前几天老张一如既往打开自己的 PS 出现了弹窗，提示如图：\n\n近期，越来越多小伙伴反馈。\n\n弹窗提示说明\n去官方购买正版\n防火墙禁止联网";

function makePasteEvent(options: {
  text?: string;
  html?: string;
  rtf?: string;
  types?: string[];
  items?: Array<{ type: string; kind?: string; getAsFile: () => File | null }>;
  files?: File[];
}) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const data: Record<string, string> = {
    "text/plain": options.text ?? "",
    "text/html": options.html ?? "",
    "text/rtf": options.rtf ?? "",
  };
  const types = options.types ?? Object.entries(data).filter(([, value]) => value.length > 0).map(([key]) => key);
  Object.defineProperty(event, "clipboardData", {
    value: {
      items: options.items ?? [],
      files: options.files ?? [],
      types,
      getData: (type: string) => data[type] ?? "",
    },
  });
  return event;
}

describe("MarkdownEditor 网页图文粘贴", () => {
  let host: HTMLDivElement;
  let root: Root;
  const ref = React.createRef<NoteEditorHandle>();

  async function render(note: Note = baseNote) {
    await act(async () => {
      root.render(<MarkdownEditor note={note} onUpdate={() => {}} ref={ref} />);
    });
  }

  function view(): EditorView {
    return EditorView.findFromDOM(host.querySelector<HTMLElement>(".cm-editor")!)!;
  }

  async function dispatchPaste(options: Parameters<typeof makePasteEvent>[0]) {
    const event = makePasteEvent(options);
    await act(async () => {
      view().contentDOM.dispatchEvent(event);
      await Promise.resolve();
      await Promise.resolve();
    });
    return event;
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.remoteImagePasteMode = "localize";
    mocks.viewMode = "source";
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    mocks.importRemoteImage.mockImplementation(async (_noteId: string, url: string) => ({
      url: `/api/attachments/local-${url.split("/").pop()}`,
      deduplicated: false,
    }));
    mocks.upload.mockImplementation(async (_noteId: string, file: File) => ({
      id: file.name,
      url: `/api/attachments/${file.name}`,
      filename: file.name,
      category: "image",
      size: file.size,
    }));
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await render();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("粘贴后立即退出编辑器会取消待执行的预览更新", async () => {
    const scheduled = vi.spyOn(globalThis, "setTimeout");
    const cancelled = vi.spyOn(globalThis, "clearTimeout");
    const pastePreviews = async () => {
      scheduled.mockClear();
      await dispatchPaste({ text: "测试正文", html: "<p>测试正文</p>" });
      return scheduled.mock.calls.flatMap(([, delay], index) =>
        delay === 200 ? [scheduled.mock.results[index].value] : [],
      );
    };
    // 只看源码时没有预览，不用准备更新。
    expect(await pastePreviews()).toEqual([]);

    await act(async () => root.render(null));
    mocks.viewMode = "split";
    await render();
    const previews = await pastePreviews();
    expect(previews.length).toBeGreaterThan(0);
    await act(async () => root.render(null));
    expect(cancelled).toHaveBeenCalledWith(previews.at(-1));
  });

  it("粘贴整篇网页图文时同时保留正文排版与所有图片，并按默认设置本地化远端图", async () => {
    const event = await dispatchPaste({ text: ARTICLE_PLAIN, html: ARTICLE_HTML });

    expect(event.defaultPrevented).toBe(true);
    expect(mocks.importRemoteImage).toHaveBeenCalledTimes(2);
    expect(mocks.importRemoteImage).toHaveBeenCalledWith(baseNote.id, "https://images.laoliang.net/uploads/2026/11/a.jpg", "paste");
    expect(mocks.importRemoteImage).toHaveBeenCalledWith(baseNote.id, "https://images.laoliang.net/uploads/2026/11/b.jpg", "paste");

    const content = ref.current?.getSnapshot?.()?.content || "";
    expect(content).toContain("前几天老张一如既往打开自己的 PS 出现了弹窗");
    expect(content).toContain("![弹窗图1](/api/attachments/local-a.jpg)");
    expect(content).toContain("![弹窗图2](/api/attachments/local-b.jpg)");
    expect(content).toContain("## 弹窗提示说明");
    expect(content).toContain("1. 去官方购买正版");
    expect(content).toContain("2. 防火墙禁止联网");
  });

  it("keep-remote 模式下同步粘贴网页图文并保留原始外链图片", async () => {
    mocks.remoteImagePasteMode = "keep-remote";
    await render({ ...baseNote });

    const event = await dispatchPaste({ text: ARTICLE_PLAIN, html: ARTICLE_HTML });

    expect(event.defaultPrevented).toBe(true);
    expect(mocks.importRemoteImage).not.toHaveBeenCalled();
    const content = ref.current?.getSnapshot?.()?.content || "";
    expect(content).toContain("![弹窗图1](https://images.laoliang.net/uploads/2026/11/a.jpg)");
    expect(content).toContain("![弹窗图2](https://images.laoliang.net/uploads/2026/11/b.jpg)");
  });

  it("部分远端图片本地化失败时仍保留失败图片的原始外链，不丢图", async () => {
    mocks.importRemoteImage
      .mockResolvedValueOnce({ url: "/api/attachments/local-a.jpg", deduplicated: false })
      .mockRejectedValueOnce(new Error("403 forbidden"));

    await dispatchPaste({ text: ARTICLE_PLAIN, html: ARTICLE_HTML });

    const content = ref.current?.getSnapshot?.()?.content || "";
    expect(content).toContain("![弹窗图1](/api/attachments/local-a.jpg)");
    expect(content).toContain("![弹窗图2](https://images.laoliang.net/uploads/2026/11/b.jpg)");
    expect(mocks.warning).toHaveBeenCalled();
  });

  it("ask 模式下用户选择保留外链时不下载远端图，选择取消时不插入", async () => {
    mocks.remoteImagePasteMode = "ask";
    await render({ ...baseNote });

    mocks.choose.mockResolvedValueOnce("keep-remote");
    await dispatchPaste({ text: ARTICLE_PLAIN, html: ARTICLE_HTML });
    expect(mocks.importRemoteImage).not.toHaveBeenCalled();
    expect(ref.current?.getSnapshot?.()?.content).toContain("https://images.laoliang.net/uploads/2026/11/a.jpg");

    await render({ ...baseNote, id: "md-paste-cancel", content: "初始内容" });
    mocks.choose.mockResolvedValueOnce(null);
    await dispatchPaste({ text: ARTICLE_PLAIN, html: ARTICLE_HTML });
    expect(ref.current?.getSnapshot?.()?.content).toBe("初始内容");
  });

  it("图文 HTML 同时附带单张预览 image/png 时不丢正文和其余图片", async () => {
    const previewFile = new File(["preview"], "preview.png", { type: "image/png" });
    await dispatchPaste({
      text: ARTICLE_PLAIN,
      html: ARTICLE_HTML,
      items: [{ type: "image/png", kind: "file", getAsFile: () => previewFile }],
      files: [previewFile],
    });

    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.importRemoteImage).toHaveBeenCalledTimes(2);
    const content = ref.current?.getSnapshot?.()?.content || "";
    expect(content).toContain("![弹窗图1](/api/attachments/local-a.jpg)");
    expect(content).toContain("![弹窗图2](/api/attachments/local-b.jpg)");
  });

  it("右键单张“复制图片”（仅单张 img、无正文）仍直接上传剪贴板图片字节", async () => {
    const copiedImage = new File(["img-bytes"], "copied.png", { type: "image/png" });
    await dispatchPaste({
      text: "",
      html: '<html><body><img src="https://example.com/protected.png" /></body></html>',
      items: [{ type: "image/png", kind: "file", getAsFile: () => copiedImage }],
      files: [copiedImage],
    });

    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(mocks.importRemoteImage).not.toHaveBeenCalled();
    expect(ref.current?.getSnapshot?.()?.content).toContain("![copied](/api/attachments/copied.png)");
  });

  it("Word/WPS 粘贴含 RTF 图片时能还原并上传为附件图片", async () => {
    const dataUrl = `data:image/jpeg;base64,${btoa("word-photo")}`;
    mocks.extractRtf.mockResolvedValueOnce([dataUrl]);
    mocks.upload.mockResolvedValueOnce({
      id: "word-1",
      url: "/api/attachments/word-1.jpg",
      filename: "word-1.jpg",
      category: "image",
      size: 10,
    });

    await dispatchPaste({
      text: "Word 图文",
      html: '<p class="MsoNormal">Word 图文<img src="file:///C:/clip_image001.jpg"></p>',
      rtf: "{\\rtf1{\\pict\\jpegblip FFD8FFE0}}",
    });

    expect(mocks.extractRtf).toHaveBeenCalledTimes(1);
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    const content = ref.current?.getSnapshot?.()?.content || "";
    expect(content).toContain("Word 图文");
    expect(content).toContain("![](/api/attachments/word-1.jpg)");
  });

  it("异步本地化期间切换笔记时不把旧粘贴写入新笔记（DCC-006）", async () => {
    let resolveImport!: (value: { url: string; deduplicated: boolean }) => void;
    mocks.importRemoteImage.mockImplementationOnce(
      () => new Promise((resolve) => { resolveImport = resolve; }),
    );

    await dispatchPaste({
      text: "旧文章",
      html: '<p>旧文章</p><img src="https://example.com/slow.png">',
    });

    await render({ ...baseNote, id: "next-note", content: "新笔记正文", contentText: "新笔记正文" });

    await act(async () => {
      resolveImport({ url: "/api/attachments/slow.png", deduplicated: false });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(ref.current?.getSnapshot?.()?.content).toBe("新笔记正文");
  });

  it("异步本地化期间编辑文档，粘贴结果仍插入映射后的原选区", async () => {
    await render({ ...baseNote, content: "前文\n\n后文", contentText: "前文 后文" });
    await act(async () => {
      view().dispatch({ selection: { anchor: 4 } });
    });

    let resolveImport!: (value: { url: string; deduplicated: boolean }) => void;
    mocks.importRemoteImage.mockImplementationOnce(
      () => new Promise((resolve) => { resolveImport = resolve; }),
    );

    await dispatchPaste({
      text: "插图",
      html: '<p>插图</p><img src="https://example.com/slow.png">',
    });

    await act(async () => {
      view().dispatch({ changes: { from: 0, insert: "新增\n" } });
    });

    await act(async () => {
      resolveImport({ url: "/api/attachments/slow.png", deduplicated: false });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(ref.current?.getSnapshot?.()?.content).toBe("新增\n前文\n\n插图\n\n![](/api/attachments/slow.png)后文");
  });

  it("光标在围栏代码块内或来自 VS Code 时不转 Markdown，保持纯文本原样粘贴", async () => {
    await render({ ...baseNote, content: "```html\n\n```", contentText: "" });
    await act(async () => {
      view().dispatch({ selection: { anchor: 8 } });
    });

    await dispatchPaste({
      text: '<img src="https://example.com/a.png">',
      html: '<p><img src="https://example.com/a.png"></p>',
    });
    expect(mocks.importRemoteImage).not.toHaveBeenCalled();
    expect(ref.current?.getSnapshot?.()?.content).toBe('```html\n<img src="https://example.com/a.png">\n```');

    await render({ ...baseNote, id: "vscode-note", content: "" });
    await dispatchPaste({
      text: "## 标题\n- 项目",
      html: '<div style="color:#d4d4d4;background-color:#1e1e1e"><span>## 标题</span></div>',
      types: ["text/plain", "text/html", "vscode-editor-data"],
    });
    expect(mocks.importRemoteImage).not.toHaveBeenCalled();
    expect(ref.current?.getSnapshot?.()?.content).toBe("## 标题\n- 项目");
  });
});
