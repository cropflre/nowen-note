// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { normalizePath, resolveConfig, type Plugin } from "vite";
import { describe, expect, it } from "vitest";

describe("React Flow 在旧内核上的兼容处理", () => {
  it("构建时去掉 Chrome 64 和 Safari 13 没有的 BigInt", async () => {
    const config = await resolveConfig({ configFile: path.join(process.cwd(), "vite.config.ts"), logLevel: "silent" }, "build");
    const plugin = config.plugins.find((item) => item.name === "nowen:react-flow-without-bigint") as Plugin;
    const transform = plugin.transform as unknown as (code: string, id: string) => { code: string } | null;

    // Vite 传给插件的模块 id 一律使用正斜杠，Windows 上也是。
    const entry = normalizePath(path.join(process.cwd(), "node_modules/@xyflow/react/dist/esm/index.js"));
    const source = readFileSync(entry, "utf8");
    // 上游不再用 BigInt 时这条会失败，那时可以把插件一起删掉。
    expect(source).toContain("BigInt(");
    expect(transform(source, entry)!.code).not.toContain("BigInt");

    expect(transform("const total = BigInt(1)", path.join(process.cwd(), "src/other.ts"))).toBeNull();
  });
});
