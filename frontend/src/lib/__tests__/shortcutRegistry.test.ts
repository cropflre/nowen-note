import { describe, expect, it } from "vitest";
import {
  SHORTCUT_COMMANDS,
  appendShortcutToTooltip,
  detectShortcutPlatform,
  findShortcutConflicts,
  formatShortcutForCommand,
  getShortcutCommand,
  isShortcutAllowedInTarget,
  resolveShortcutCommandIdByTooltipLabel,
  shortcutMatchesEvent,
} from "@/lib/shortcutRegistry";

describe("shortcutRegistry", () => {
  it("formats platform-specific modifier labels", () => {
    expect(formatShortcutForCommand("bold", "windows", "web")).toBe("Ctrl+B");
    expect(formatShortcutForCommand("bold", "linux", "web")).toBe("Ctrl+B");
    expect(formatShortcutForCommand("bold", "macos", "web")).toBe("⌘B");
    expect(formatShortcutForCommand("shortcut-help", "macos", "desktop")).toBe("⌘⇧/");
  });

  it("uses surface-specific bindings instead of advertising browser-reserved shortcuts", () => {
    expect(formatShortcutForCommand("new-note", "windows", "web")).toBe("Alt+N");
    expect(formatShortcutForCommand("new-note", "windows", "desktop")).toBe("Ctrl+N");
    expect(formatShortcutForCommand("new-note", "macos", "desktop")).toBe("⌘N");
    expect(formatShortcutForCommand("global-search", "windows", "web")).toBe("");
    expect(formatShortcutForCommand("global-search", "windows", "desktop")).toBe("Ctrl+F");
    expect(getShortcutCommand("shortcut-help")?.availableIn).toEqual(["web", "desktop"]);
  });

  it("keeps active command-palette command IDs backed by the registry", () => {
    expect(getShortcutCommand("toggle-note-list")).toBeUndefined();
    for (const commandId of [
      "toggle-editor-fullscreen",
      "split-right",
      "split-down",
      "close-split",
    ]) {
      expect(getShortcutCommand(commandId), commandId).toBeDefined();
    }
    expect(formatShortcutForCommand("command-palette", "windows", "web")).toBe("Ctrl+K");
    expect(formatShortcutForCommand("toggle-note-list", "windows", "web")).toBe("");
    expect(formatShortcutForCommand("split-right", "windows", "web")).toBe("");
  });

  it("detects the current desktop platform", () => {
    expect(detectShortcutPlatform({ platform: "MacIntel" })).toBe("macos");
    expect(detectShortcutPlatform({ platform: "Win32" })).toBe("windows");
    expect(detectShortcutPlatform({ platform: "Linux x86_64" })).toBe("linux");
  });

  it("keeps the default registry free of overlapping shortcut conflicts per surface", () => {
    expect(findShortcutConflicts(SHORTCUT_COMMANDS)).toEqual([]);
  });

  it("在 Mac 上按住 Option 时按键位匹配，不受变出来的字符影响", () => {
    const press = (key: string, code: string, keyCode: number, platform: "macos" | "windows" = "macos", meta = false) => shortcutMatchesEvent(
      meta ? "heading-1" : "new-note",
      { key, code, keyCode, altKey: true, metaKey: meta, ctrlKey: false, shiftKey: false },
      platform,
      "web",
    );
    // ⌥N 是死键：在输入框里 keyCode 也变成 229，只剩键位可看。
    expect(press("Dead", "KeyN", 78)).toBe(true);
    expect(press("Dead", "KeyN", 229)).toBe(true);
    expect(press("¡", "Digit1", 49, "macos", true)).toBe(true);
    // 键盘布局不同时以布局上的字母为准：这个键位在另一种布局里不是 N。
    expect(press("˜", "KeyN", 66)).toBe(false);
    expect(press("π", "KeyP", 80)).toBe(false);
    expect(press("Dead", "KeyN", 78, "windows")).toBe(false);
  });

  it("matches keyboard events using Mod and surface semantics", () => {
    expect(shortcutMatchesEvent("shortcut-help", {
      key: "?",
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: true,
    }, "windows", "web")).toBe(true);

    expect(shortcutMatchesEvent("new-note", {
      key: "n",
      ctrlKey: false,
      metaKey: false,
      altKey: true,
      shiftKey: false,
    }, "windows", "web")).toBe(true);

    expect(shortcutMatchesEvent("new-note", {
      key: "n",
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: false,
    }, "windows", "web")).toBe(false);
  });

  it("resolves localized toolbar labels and appends the right shortcut", () => {
    expect(resolveShortcutCommandIdByTooltipLabel("加粗")).toBe("bold");
    expect(resolveShortcutCommandIdByTooltipLabel("Heading 3")).toBe("heading-3");
    expect(appendShortcutToTooltip("加粗", "windows", "web")).toBe("加粗 (Ctrl+B)");
    expect(appendShortcutToTooltip("清除格式 (Ctrl+Shift+X)", "windows", "web"))
      .toBe("清除格式 (Ctrl+Shift+X)");
  });

  it("uses Word-style alignment keys and moves inline code to Shift+E (Issue #915)", () => {
    expect(formatShortcutForCommand("align-center", "windows", "desktop")).toBe("Ctrl+E");
    expect(formatShortcutForCommand("align-center", "macos", "web")).toBe("⌘E");
    expect(formatShortcutForCommand("align-left", "windows", "web")).toBe("Ctrl+L");
    expect(formatShortcutForCommand("align-left", "macos", "desktop")).toBe("⌘L");
    expect(formatShortcutForCommand("inline-code", "windows", "web")).toBe("Ctrl+Shift+E");
    expect(formatShortcutForCommand("tab-spaces", "windows", "desktop")).toBe("Tab");
    expect(getShortcutCommand("align-center")?.customizable).toBe(true);
    expect(getShortcutCommand("align-left")?.customizable).toBe(true);
    expect(appendShortcutToTooltip("居中对齐", "windows", "web")).toBe("居中对齐 (Ctrl+E)");
    expect(appendShortcutToTooltip("Align Left", "macos", "desktop")).toBe("Align Left (⌘L)");

    const ctrlE = { key: "e", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false };
    expect(shortcutMatchesEvent("align-center", ctrlE, "windows", "desktop")).toBe(true);
    expect(shortcutMatchesEvent("inline-code", ctrlE, "windows", "desktop")).toBe(false);
    expect(shortcutMatchesEvent("inline-code", { ...ctrlE, key: "E", shiftKey: true }, "windows", "desktop")).toBe(true);
  });

  it("registers text-color and highlight shortcuts with conflict-free defaults", () => {
    expect(formatShortcutForCommand("text-color", "windows", "web")).toBe("Ctrl+Shift+K");
    expect(formatShortcutForCommand("text-color", "macos", "desktop")).toBe("⌘⇧K");
    expect(formatShortcutForCommand("highlight", "windows", "web")).toBe("Ctrl+Shift+H");
    expect(formatShortcutForCommand("highlight", "macos", "desktop")).toBe("⌘⇧H");
    expect(getShortcutCommand("text-color")?.customizable).toBe(true);
    expect(getShortcutCommand("highlight")?.customizable).toBe(true);
    expect(resolveShortcutCommandIdByTooltipLabel("文字颜色")).toBe("text-color");
    expect(resolveShortcutCommandIdByTooltipLabel("文字背景色")).toBe("highlight");
    expect(appendShortcutToTooltip("文字颜色", "windows", "web")).toBe("文字颜色 (Ctrl+Shift+K)");
    expect(appendShortcutToTooltip("高亮", "windows", "web")).toBe("高亮 (Ctrl+Shift+H)");
  });

  it("exposes shared Markdown categories without duplicating command IDs", () => {
    expect(getShortcutCommand("bold")?.secondaryCategories).toContain("markdown");
    expect(new Set(SHORTCUT_COMMANDS.map((command) => command.id)).size).toBe(SHORTCUT_COMMANDS.length);
  });

  it("enforces shortcut target scopes", () => {
    const input = document.createElement("input");
    const div = document.createElement("div");
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    editor.className = "ProseMirror";
    expect(isShortcutAllowedInTarget("command-palette", input)).toBe(false);
    expect(isShortcutAllowedInTarget("command-palette", div)).toBe(true);
    expect(isShortcutAllowedInTarget("bold", input)).toBe(false);
    expect(isShortcutAllowedInTarget("bold", editor)).toBe(true);
    expect(isShortcutAllowedInTarget("toggle-note-list", input)).toBe(false);
  });
});
