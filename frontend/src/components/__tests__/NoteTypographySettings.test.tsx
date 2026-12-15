import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { CHINESE_WRITING } from "@/lib/noteTypography";
import { NoteTypographySettings } from "../NoteTypographySettings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("previews changes without saving, keeps heading choices with the preset, and supports cancel and reset", async () => {
  await i18n.changeLanguage("zh-CN");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const save = vi.fn();
  const headings = { h2: { size: 27, left: 9 } };
  const click = (text: string) => act(() => {
    const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent === text);
    expect(button).toBeDefined();
    button!.click();
  });
  try {
    await act(async () => root.render(<NoteTypographySettings
      value={{ headings }} save={save} fontName="Test" fontSize={16} compact={false} />));
    click("中文写作");
    click("h2");
    expect(host.querySelector(".note-typography-preview h2")).toBeTruthy();
    expect(host.querySelector("style")?.textContent).toContain("text-indent:2em");
    click("取消");
    expect(save).not.toHaveBeenCalled();
    expect(host.querySelector("style")?.textContent).not.toContain("text-indent:2em");
    click("中文写作");
    click("应用排版");
    expect(save).toHaveBeenCalledWith({ ...CHINESE_WRITING, headings });
    click("重置排版");
    click("应用排版");
    expect(save).toHaveBeenLastCalledWith({});
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
