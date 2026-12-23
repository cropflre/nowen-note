// @vitest-environment node
import { buildSync } from "esbuild";
import { expect, it } from "vitest";

/**
 * 后端的契约测试会直接加载手机同步引擎，那个 CI 任务只装后端依赖，引擎一旦静态引用 npm 包就整个跑不起来。
 * 本机的依赖总是齐的，跑后端用例发现不了，所以在这里沿静态依赖查一遍。
 */
it("同步引擎的静态依赖里没有 npm 包", () => {
  const entry = "src/lib/mobileSyncEngine.ts";
  const { metafile } = buildSync({ entryPoints: [entry], bundle: true, write: false, metafile: true, packages: "external", format: "esm", outdir: "unused" });
  const files = [entry], packages: string[] = [];
  for (const file of files) for (const item of metafile.inputs[file].imports) {
    if (item.kind === "dynamic-import") continue;
    if (item.external) packages.push(`${file} -> ${item.path}`);
    else if (!files.includes(item.path)) files.push(item.path);
  }
  expect(packages).toEqual([]);
});
