import { Editor, generateHTML } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ on: true, plugin: true, read: vi.fn() }));
vi.mock("@capacitor/core", async (original) => {
  const actual = await original<typeof import("@capacitor/core")>();
  return {
    ...actual,
    Capacitor: Object.assign(Object.create(actual.Capacitor), {
      isNativePlatform: () => native.on, isPluginAvailable: (name: string) => name === "NowenClipboard" && native.plugin,
    }),
    registerPlugin: (name: string) => (name === "NowenClipboard" ? { read: native.read } : {}),
  };
});

import { pasteBlock } from "@/components/blockMenuActions";
import { getTiptapExtensions } from "@/lib/contentFormat";
import { readClipboardText } from "@/lib/clipboardRead";

const denied = () => Promise.reject(new DOMException("Read permission denied.", "NotAllowedError"));
const textBox = () => generateHTML({ type: "doc", content: [{ type: "callout", content: [{ type: "paragraph", content: [{ type: "text", text: "剪下的文本框" }] }] }] }, getTiptapExtensions());
const phone = { platform: "Linux", userAgent: "Android", clipboard: { read: vi.fn(denied), readText: vi.fn(denied) } };
let editor: Editor;

beforeEach(() => {
  Object.assign(native, { on: true, plugin: true });
  native.read.mockReset().mockResolvedValue({ text: "剪下的文本框", html: textBox() });
  vi.stubGlobal("navigator", phone);
  editor = new Editor({ extensions: getTiptapExtensions(), content: "<p>原来的段落</p>" });
});
afterEach(() => { editor.destroy(); vi.unstubAllGlobals(); });

describe("点“粘贴”时读剪贴板", () => {
  it("手机的网页组件不许页面读剪贴板，块菜单的粘贴由应用代读", async () => {
    expect(await pasteBlock(editor, 1)).toBe(true);
    expect(editor.getJSON().content!.map((node) => node.type)).toEqual(["callout", "paragraph"]);
    expect(editor.state.doc.textContent).toBe("剪下的文本框原来的段落");
    expect(phone.clipboard.read).not.toHaveBeenCalled();
  });

  it("剪贴板里只有纯文本时按原样粘贴，空的时候报粘贴失败", async () => {
    native.read.mockResolvedValue({ text: "<b>不是格式</b>", html: "" });
    expect(await pasteBlock(editor, 1)).toBe(true);
    expect(editor.state.doc.textContent).toContain("<b>不是格式</b>");
    expect(await readClipboardText()).toBe("<b>不是格式</b>");
    native.read.mockResolvedValue({ text: "", html: "" });
    expect(await pasteBlock(editor, 1)).toBe(false);
  });

  it("旧安装包没有这个能力时照旧提示粘贴失败，不会改动正文", async () => {
    native.plugin = false;
    const before = editor.getJSON();
    expect(await pasteBlock(editor, 1)).toBe(false);
    expect(editor.getJSON()).toEqual(before);
    await expect(readClipboardText()).rejects.toThrow("Read permission denied.");
  });

  it("浏览器里仍由页面自己读", async () => {
    native.on = false;
    vi.stubGlobal("navigator", { ...phone, clipboard: { readText: vi.fn(async () => "电脑上的文字") } });
    expect(await readClipboardText()).toBe("电脑上的文字");
    expect(await pasteBlock(editor, 1)).toBe(true);
    expect(editor.state.doc.textContent).toContain("电脑上的文字");
    expect(native.read).not.toHaveBeenCalled();
  });
});
