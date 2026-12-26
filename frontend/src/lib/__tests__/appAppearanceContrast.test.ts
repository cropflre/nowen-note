import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_APPEARANCES, type AppAppearanceTokens } from "../appAppearance";

type Rgba = [number, number, number, number];

function parse(value: string): Rgba {
  if (value.startsWith("#")) {
    const number = parseInt(value.slice(1), 16);
    return [number >> 16, (number >> 8) & 255, number & 255, 1];
  }
  const [r, g, b, a = 1] = value.match(/[\d.]+/g)!.map(Number);
  return [r, g, b, a];
}
const over = (front: Rgba, back: Rgba): Rgba => [0, 1, 2].map((i) => front[i] * front[3] + back[i] * (1 - front[3])).concat(1) as Rgba;
function luminance(color: Rgba): number {
  const [r, g, b] = color.map((value) => { const v = value / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(front: Rgba, back: Rgba): number {
  const [a, b] = [luminance(over(front, back)), luminance(back)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
/** Every surface ordinary text sits on, with and without the hover layer. */
function surfaces(tokens: AppAppearanceTokens): Rgba[] {
  const plain = [tokens.bg, tokens.surface, tokens.sidebarSolid, tokens.elevatedSolid].map(parse);
  return [...plain, ...plain.map((surface) => over(parse(tokens.hover), surface))];
}

/** The variables of a theme as src/index.css declares them. */
function stylesheet(selector: string): string {
  const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
  return css.split(`\n${selector} {`).slice(1).map((rest) => rest.slice(0, rest.indexOf("\n}"))).find((body) => body.includes("--color-accent-primary:"))!;
}

const palette = createRequire(import.meta.url)("tailwindcss/colors") as Record<string, Record<string, string>>;
const shade500 = (hue: string) => palette[hue][500];

describe("text contrast of every appearance", () => {
  for (const appearance of APP_APPEARANCES) for (const mode of ["light", "dark"] as const) {
    const tokens = appearance.modes[mode];
    it(`${appearance.id} ${mode} reaches 4.5:1`, () => {
      for (const key of ["textPrimary", "textSecondary", "textTertiary", "accentPrimary", "accentDanger"] as const) {
        const lowest = Math.min(...surfaces(tokens).map((surface) => contrast(parse(tokens[key]), surface)));
        expect(lowest, `${key} ${tokens[key]}`).toBeGreaterThanOrEqual(4.5);
      }
      // Badges and buttons put these colours on a light tint of themselves.
      for (const [key, tint] of [["accentPrimary", 0.15], ["accentDanger", 0.1]] as const) {
        for (const surface of [tokens.bg, tokens.surface, tokens.elevatedSolid]) {
          const [r, g, b] = parse(tokens[key]);
          expect(contrast(parse(tokens[key]), over([r, g, b, tint], parse(surface))), `${key} on its own tint`).toBeGreaterThanOrEqual(4.5);
        }
      }
      for (const key of ["accentFill", "accentDangerFill"] as const) {
        expect(contrast(parse("#ffffff"), parse(tokens[key])), `white on ${key}`).toBeGreaterThanOrEqual(4.5);
      }
      for (const key of ["pmPlaceholder", "pmTaskDone"] as const) {
        for (const surface of [tokens.bg, tokens.surface]) expect(contrast(parse(tokens[key]), parse(surface)), key).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(parse(tokens.pmCodeText), over(parse(tokens.pmCodeBg), parse(tokens.bg))), "inline code").toBeGreaterThanOrEqual(4.5);
    });

    // Components also write greys and status colours as plain Tailwind classes; tailwind.config.cjs gives them the theme's values.
    it(`${appearance.id} ${mode} keeps text-zinc-400, text-amber-600 and the like readable`, () => {
      const { textColor } = createRequire(import.meta.url)(resolve(process.cwd(), "tailwind.config.cjs")).theme.extend;
      const skin = appearance.id === "macos" ? stylesheet(`:root[data-skin="macos"]${mode === "dark" ? ".dark" : ""}`) : "";
      const css = skin + stylesheet(mode === "light" ? ":root" : ".dark"), own: Record<string, string> = { "--color-text-secondary": tokens.textSecondary, "--color-text-tertiary": tokens.textTertiary, "--color-accent-danger": tokens.accentDanger };
      let checked = 0;
      for (const [hue, shades] of Object.entries(textColor as Record<string, Record<string, (options: object) => string>>)) for (const [shade, color] of Object.entries(shades)) {
        const variable = color({}).slice(4, -1), declared = css.match(new RegExp(`${variable}: ([^;]+);`))?.[1] ?? "", value = parse(own[declared.slice(4, -1)] ?? declared);
        const lowest = Math.min(...surfaces(tokens).map((surface) => contrast(value, surface)));
        expect(lowest, `text-${hue}-${shade} ${declared}`).toBeGreaterThanOrEqual(4.5);
        // Status badges put the colour on a light tint of its 500 shade: red on 10%, the others up to 15%.
        if (hue !== "zinc") expect(contrast(value, over([...parse(shade500(hue)).slice(0, 3), hue === "red" ? 0.1 : 0.15] as Rgba, parse(tokens.elevatedSolid))), `text-${hue}-${shade} on its tint`).toBeGreaterThanOrEqual(4.5);
        checked++;
      }
      expect(checked).toBeGreaterThanOrEqual(18);
    });
  }

  it("keeps the stylesheet used before the script runs in step with the default appearance", () => {
    for (const [selector, tokens] of [[":root", APP_APPEARANCES[0].modes.light], [".dark", APP_APPEARANCES[0].modes.dark]] as const) {
      for (const [name, value] of [["text-secondary", tokens.textSecondary], ["text-tertiary", tokens.textTertiary], ["accent-primary", tokens.accentPrimary], ["accent-fill", tokens.accentFill], ["accent-danger", tokens.accentDanger], ["accent-danger-fill", tokens.accentDangerFill]]) {
        expect(stylesheet(selector)).toContain(`--color-${name}: ${value};`);
      }
    }
  });
});
