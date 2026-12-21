import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const noteListSource = readFileSync(
  path.resolve(__dirname, "../noteList/useNoteContextActions.ts"),
  "utf8",
);
const menuSource = readFileSync(path.resolve(__dirname, "../noteList/createNoteMenuItems.tsx"), "utf8");

describe("NoteList 保存为模板", () => {
  it("在单笔记右键菜单中复用笔记模板保存能力", () => {
    expect(noteListSource).toContain('import { noteTemplatesApi } from "@/lib/noteTemplatesApi";');
    expect(menuSource).toContain('id: "save_as_template"');
    expect(menuSource).toContain('label: t("note.contextMenu.saveAsTemplate")');
    expect(noteListSource).toContain('case "save_as_template"');
    expect(noteListSource).toContain('title: t("note.contextMenu.saveAsTemplate")');
    expect(noteListSource).toContain("await noteTemplatesApi.createFromNote(targetId, name.trim())");
    expect(noteListSource).toContain('toast.success(t("noteList.templateSaved"))');
  });

  it("锁定笔记和不支持的内容格式不可保存为模板", () => {
    expect(menuSource).toContain("targetNote.isLocked === 1");
    expect(menuSource).toContain('targetNote.contentFormat !== "markdown"');
    expect(menuSource).toContain('targetNote.contentFormat !== "tiptap-json"');
  });
});
