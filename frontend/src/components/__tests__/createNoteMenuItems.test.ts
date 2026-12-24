import { describe, expect, it } from "vitest";
import i18n from "@/i18n";
import type { ContextMenuItem } from "@/components/ContextMenu";
import { createNoteMenuItems } from "../noteList/createNoteMenuItems";

type Options = Parameters<typeof createNoteMenuItems>[0];

function menuFor(note: object): Map<string, ContextMenuItem> {
  const items = createNoteMenuItems({
    state: { notes: [{ id: "n1", title: "测试", isLocked: 0, ...note }] } as unknown as Options["state"],
    menu: { targetId: "n1" } as Options["menu"], selectedIds: new Set(), t: i18n.t, contextExcelEnabled: true,
  })();
  const flat = (list: ContextMenuItem[]): ContextMenuItem[] => list.flatMap((item) => [item, ...flat(item.children ?? [])]);
  return new Map(flat(items).map((item) => [item.id, item]));
}

describe("笔记列表右键菜单", () => {
  it("演示文稿不能转换格式或存为模板，只能导出 PPTX", () => {
    // 旧版本同步过的演示文稿类型是普通笔记，按正文格式认。
    for (const noteType of ["ppt", "normal"]) {
      const menu = menuFor({ noteType, contentFormat: "ppt-json" });
      expect(menu.get("convert_format")?.disabled).toBe(true);
      expect(menu.get("save_as_template")?.disabled).toBe(true);
      expect(menu.get("export_submenu")?.children?.map((item) => item.id)).toEqual(["export_ppt"]);
    }
  });

  it("普通笔记仍能转换并导出各种格式", () => {
    const menu = menuFor({ noteType: "normal", contentFormat: "tiptap-json" });
    expect(menu.get("convert_format")?.disabled).toBe(false);
    expect(menu.get("save_as_template")?.disabled).toBe(false);
    expect(menu.has("export_md")).toBe(true);
    expect(menu.has("export_ppt")).toBe(false);
  });
});
