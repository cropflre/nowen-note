import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE = path.resolve(__dirname, "../..");
const REGISTERED = /useMobileBackClose\(|<MobileBackClose|registerMobileBackHandler\(|useOverlayEscape|useDismissLayer\(|useFileToolDialog\(/;

/** 不需要自己登记的浮层，写明原因。 */
const EXCEPTIONS: Record<string, string> = {
  "App.tsx": "侧栏的遮罩，侧栏由 useBackButton 自己关",
  "components/DesktopUpdateCenterCore.tsx": "只在桌面端出现",
  "components/SharedNoteCommentIdentityRuntime.tsx": "公开分享页，在浏览器里打开",
  "components/SharedNoteView.tsx": "公开分享页，在浏览器里打开",
  "components/TaskDataTransferBridge.tsx": "旧版实现，页面用的是 V2",
  "components/common/UpdateNotifier.tsx": "强制升级提示不能关闭，返回键照常退出应用",
  "components/editorPane/MobileOutlinePanel.tsx": "由 EditorPane 登记",
  "components/share/ShareOutline.tsx": "公开分享页，在浏览器里打开",
};

/** 监听了点外面、但没有东西可关的，写明原因。 */
const OUTSIDE_EXCEPTIONS: Record<string, string> = {
  "components/EditorImageTransformBridge.tsx": "按下时测量图片尺寸",
  "components/MarkdownEditorImpl.tsx": "记录最近一次触摸的时间",
  "components/TiptapEditorInitializationRuntime.tsx": "判断图片预览上是不是轻点，预览自己登记",
};

function sources(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sources(path.join(directory, entry.name));
    return entry.name.endsWith(".tsx") ? [path.join(directory, entry.name)] : [];
  });
}

/** 盖住整个页面、挡住操作的层；纯装饰背景不算。 */
function coversPage(source: string): boolean {
  return source.split("\n").some((line) => (
    (line.includes("fixed inset-0") && !line.includes("pointer-events-none")) || (line.includes("aria-modal") && !line.includes('aria-modal="false"'))
  ));
}

const closers = (code: string) => (code.match(/\b(?:set[A-Z]\w*|on(?:Close|Cancel|Dismiss)\w*|close(?!st\b)\w*)\b/g) ?? []).map((name) => name.replace(/Ref$/, ""));

/** 点外面就关的菜单和选择器里，返回键关不掉的那些：两边调用的关闭函数对不上。 */
function menusWithoutBack(source: string): string[] {
  const back = source.split(REGISTERED).slice(1).map((code) => closers(code.slice(0, 200)));
  return [...source.matchAll(/(?:document|window)\.addEventListener\("(?:mousedown|pointerdown)"/g)].flatMap(({ index }) => {
    const outside = closers(source.slice(source.lastIndexOf("Effect(", index), index));
    const at = back.findIndex((names) => names.some((name) => outside.includes(name)));
    if (at >= 0) back.splice(at, 1);
    return at >= 0 ? [] : [[...new Set(outside)].join("/")];
  });
}

describe("手机返回键与浮层", () => {
  const files = sources(SOURCE)
    .map((file) => ({ name: path.relative(SOURCE, file).split(path.sep).join("/"), source: fs.readFileSync(file, "utf8") }));
  const overlays = files.filter(({ source }) => coversPage(source));

  it("每个盖住页面的浮层都登记了返回键，否则会直接操作到下面的页面", () => {
    const missing = overlays.filter(({ name, source }) => !REGISTERED.test(source) && !(name in EXCEPTIONS)).map(({ name }) => name);
    expect(missing).toEqual([]);
  });

  it("例外名单里没有过期的条目", () => {
    const unregistered = new Set(overlays.filter(({ source }) => !REGISTERED.test(source)).map(({ name }) => name));
    expect(Object.keys(EXCEPTIONS).filter((name) => !unregistered.has(name))).toEqual([]);
  });

  it("点外面能关的菜单和选择器，返回键也能关，否则会直接退出笔记或应用", () => {
    const missing = files.flatMap(({ name, source }) => menusWithoutBack(source).map((menu) => `${name} ${menu}`.trim()));
    expect(missing.filter((menu) => !(menu.split(" ")[0] in OUTSIDE_EXCEPTIONS))).toEqual([]);
    expect(Object.keys(OUTSIDE_EXCEPTIONS).filter((name) => !missing.some((menu) => menu.startsWith(name)))).toEqual([]);
  });
});
