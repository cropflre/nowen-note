import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const files = readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file) && !file.includes("__tests__"))
  .map((file) => file.replace(/\\/g, "/"));

/**
 * React.lazy 下载失败时把错误一路抛到最外层，整个界面都会被错误页换掉，而且同一个组件之后再也不会重新下载。
 * 所以页面里的一部分用 LoadOnDemand（本地失败卡片和重试），弹窗和菜单用 lazyDialog，后台常驻的用 SilentLazyMount。
 * 下面这些可以直接用：它们自己就是整个页面，或者外面已经有自己的边界。
 */
const DIRECT: Record<string, string> = {
  "main.tsx": "整页入口，外面是 ApplicationBootErrorBoundary",
  "App.tsx": "授权页，占满整页",
  "components/LazySidebarRuntime.tsx": "启动时就下载的主界面",
  "components/LazyNavRailRuntime.tsx": "启动时就下载的主界面",
  "components/LazySharedNoteViewRuntime.tsx": "分享页整页",
  "components/LazyNotebookShareJoinViewRuntime.tsx": "加入共享目录整页",
  "components/SharedNoteView.tsx": "分享页要看的正文",
  "components/share/GuestNoteEditor.tsx": "分享页要写的正文",
  "components/GlobalBridges.tsx": "SilentLazyMount",
  "components/DeferredGlobalFeatureCentersMount.tsx": "SilentLazyMount",
  "components/BlockEmbedExtension.tsx": "SilentErrorBoundary，失败时留着纯文字",
  "components/LoadOnDemand.tsx": "带边界和重试的实现本身",
};

describe("按需下载失败只影响自己那一块", () => {
  it("直接使用 React.lazy 的只有整页入口和自带边界的位置", () => {
    const using = files.filter((file) => /\blazy\(/.test(readFileSync(path.join(root, file), "utf8")));
    expect(using.sort()).toEqual(Object.keys(DIRECT).sort());
  });
});
