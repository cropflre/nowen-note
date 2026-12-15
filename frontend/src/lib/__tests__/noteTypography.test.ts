import { describe, expect, it } from "vitest";
import { CHINESE_WRITING, HEADING_LEVELS, noteTypographyCss, normalizeNoteTypography } from "../noteTypography";

describe("note typography (#972)", () => {
  it("keeps old preferences inert and strips malformed cache values", () => {
    expect(noteTypographyCss({})).toBe("");
    const prefs = normalizeNoteTypography({
      paper: "#fff;} body {display:none", color: "url(x)", lineHeight: 999, before: -2,
      indent: "false", headings: { h1: { font: "__proto__", size: 9 }, h6: { weight: 123 }, h7: { left: 1 } },
    });
    expect(noteTypographyCss(prefs)).toBe("");
  });

  it("projects only into inheriting note surfaces, with independent modes and no inline overrides", () => {
    const css = noteTypographyCss(CHINESE_WRITING);
    expect(css).toContain(".note-theme-surface:not([data-note-theme])");
    expect(css).toContain(".nowen-md-preview > [data-markdown-segment]");
    expect(css).toContain(" > p{line-height:1.8;margin-top:0px;margin-bottom:8px}");
    expect(css).toContain("text-indent:2em");
    expect(css).toContain("text-align: center");
    expect(css).not.toMatch(/!important|cm-content|\.nowen-md-editor/);
    expect(noteTypographyCss(CHINESE_WRITING, "dark")).not.toContain(CHINESE_WRITING.paper);
    expect(noteTypographyCss(CHINESE_WRITING, "light")).not.toContain(CHINESE_WRITING.darkPaper);
  });

  it.each(HEADING_LEVELS)("styles %s without changing any other level", level => {
    const css = noteTypographyCss({ headings: { [level]: {
      font: "kai", size: 24, weight: 600, color: "#123456", darkColor: "#abcdef",
      top: 12, right: 10, bottom: 8, left: 0,
    } } });
    expect(css).toContain(" > " + level + "{font-family:Kaiti SC");
    expect(css).toContain("font-size:24px;font-weight:600;margin-top:12px;margin-right:10px;margin-bottom:8px;margin-left:0px");
    expect(css).toContain("color:#123456");
    expect(css).toContain("color:#abcdef");
    for (const other of HEADING_LEVELS) if (level !== other) expect(css).not.toContain(" > " + other);
  });
});
