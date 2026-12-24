#!/usr/bin/env node
/**
 * 从 SVG 生成扩展所需的 PNG 图标（16 / 32 / 48 / 128）。
 *
 * 统一使用主应用发布的 SVG，依赖 sharp 生成真正的 PNG。
 * 每个浏览器构建执行此脚本，避免插件与主应用品牌漂移。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const srcSvg = join(root, "../../frontend/public/nowen-note-icon.svg");
const outDir = join(root, "public/icons");

mkdirSync(outDir, { recursive: true });

const sizes = [16, 32, 48, 128];

(async () => {
  // A missing dependency must fail the build rather than ship stale branding.
  const sharp = (await import("sharp")).default;
  const svg = readFileSync(srcSvg);
  writeFileSync(join(outDir, "icon.svg"), svg);
  for (const s of sizes) {
    const out = join(outDir, `icon-${s}.png`);
    await sharp(svg, { density: 384 })
      .resize(s, s, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ compressionLevel: 9 })
      .toFile(out);
    console.log(`[gen-icons] → ${out}`);
  }
})().catch((e) => {
  console.error("[gen-icons] failed:", e);
  process.exit(1);
});
