import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildCustomFontFamilyValue,
  FONT_FAMILY_PRESETS,
  formatFontFamilyDisplayName,
  isValidFontFamily,
  normalizeSafeFontFamily,
  TextStyleKit,
} from "../FontSizeExtension";

const editors: Editor[] = [];

afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy());
});

describe("FontFamily extension & helpers", () => {
  it("validates safe font families and rejects CSS injection payloads", () => {
    expect(isValidFontFamily("'SimSun', 'Songti SC', serif")).toBe(true);
    expect(isValidFontFamily("思源黑体, sans-serif")).toBe(true);
    expect(isValidFontFamily(buildCustomFontFamilyValue("abcdef12-3456"))).toBe(true);

    expect(isValidFontFamily("")).toBe(false);
    expect(isValidFontFamily("Arial; background: red")).toBe(false);
    expect(isValidFontFamily("url(https://evil.example/a.woff2)")).toBe(false);
    expect(isValidFontFamily("Arial } body { color: red")).toBe(false);
    expect(normalizeSafeFontFamily("expression(alert(1))")).toBeNull();
  });

  it("formats preset, custom uploaded, and imported font names cleanly", () => {
    const songti = FONT_FAMILY_PRESETS.find((item) => item.key === "songti")!;
    expect(formatFontFamilyDisplayName(songti.value)).toBe("宋体");
    expect(formatFontFamilyDisplayName(songti.value, { isEnglish: true })).toBe("SimSun");
    expect(formatFontFamilyDisplayName("'SimSun'")).toBe("宋体");
    expect(
      formatFontFamilyDisplayName(buildCustomFontFamilyValue("12345678-9999"), {
        customFonts: [{ id: "12345678-9999", name: "霞鹜文楷" }],
      }),
    ).toBe("霞鹜文楷");
    expect(formatFontFamilyDisplayName("'Fira Sans', sans-serif")).toBe("Fira Sans");
  });

  it("applies and clears selection fontFamily while ignoring unsafe values", () => {
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: [StarterKit, ...TextStyleKit],
      content: "<p>测试文字</p>",
    });
    editors.push(editor);

    editor.commands.setTextSelection({ from: 1, to: 5 });
    const kaiti = FONT_FAMILY_PRESETS.find((item) => item.key === "kaiti")!.value;
    expect(editor.chain().setFontFamily(kaiti).run()).toBe(true);
    expect(editor.getAttributes("textStyle").fontFamily).toBe(kaiti);

    // 危险值应被拒绝，原字体不受污染
    expect(editor.chain().setFontFamily("Arial; color: red").run()).toBe(false);
    expect(editor.getAttributes("textStyle").fontFamily).toBe(kaiti);

    // 清除恢复默认字体
    expect(editor.chain().unsetFontFamily().run()).toBe(true);
    expect(editor.getAttributes("textStyle").fontFamily ?? null).toBeNull();
  });
});
