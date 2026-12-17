import { describe, expect, it } from "vitest";
import {
  hasLowContrastOnDark,
  normalizeLegacyFontColors,
  parseCssForegroundColor,
} from "@/lib/pasteForegroundColor";

describe("paste foreground color normalization", () => {
  it("normalizes legacy font colors so the paste sanitizer can preserve them", () => {
    const normalized = normalizeLegacyFontColors('<font color="#ffffff"><b>Hello</b></font>');
    expect(normalized).toContain("<span");
    expect(normalized).toContain("color");
    expect(normalized).toContain("<b>Hello</b>");
  });

  it("parses alpha-aware CSS colors", () => {
    expect(parseCssForegroundColor("#00000000")?.a).toBe(0);
    expect(parseCssForegroundColor("rgb(255 255 255 / 50%)")).toMatchObject({ r: 255, g: 255, b: 255, a: 0.5 });
  });
});

describe("dark note foreground contrast", () => {
  it("detects dark and partially transparent text on the default dark background", () => {
    for (const value of ["black", "#0f172a", "rgb(17, 24, 39)", "hsl(0 0% 20%)", "rgba(255,255,255,0.2)"]) {
      expect(hasLowContrastOnDark(value), value).toBe(true);
    }
  });

  it("preserves readable colors, transparent text and inherited colors", () => {
    for (const value of ["#ef4444", "#fff", "transparent", "currentColor", "var(--pm-text)", ""]) {
      expect(hasLowContrastOnDark(value), value).toBe(false);
    }
  });
});
