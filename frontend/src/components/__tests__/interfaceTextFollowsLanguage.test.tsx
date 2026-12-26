import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import i18n from "@/i18n";
import { TaskEmptyState } from "@/components/tasks/TaskEmptyState";
import { TaskOverview } from "@/components/tasks/TaskOverview";
import { FontSizePopover } from "@/components/tiptap/FontSizePopover";
import { LineHeightPopover } from "@/components/tiptap/LineHeightPopover";
import { createDefaultPptDeck, createSlide, PPT_LAYOUTS } from "@/office/ir/presentation";
import type { Task, TaskStats } from "@/types";

const editor = { getAttributes: () => ({}), isActive: () => false };
const task = { id: "task-1", title: "Overdue task", isCompleted: 0, dueDate: "2020-01-01", dueAt: null } as unknown as Task;
const stats = { total: 1, completed: 0, pending: 1, overdue: 1, today: 0, week: 0 } as unknown as TaskStats;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  await i18n.changeLanguage("en");
});

const shown = () => [
  document.body.textContent,
  ...[...document.querySelectorAll("[title],[aria-label]")].map((element) => `${element.getAttribute("title") ?? ""} ${element.getAttribute("aria-label") ?? ""}`),
].join(" ");
const press = (button: Element) => act(() => { button.dispatchEvent(new MouseEvent("click", { bubbles: true })); });

describe("界面文字跟着所选语言走", () => {
  it.each(["en", "ko"])("字号、行距、空清单和逾期时长在 %s 界面里没有中文", async (language) => {
    await i18n.changeLanguage(language);
    act(() => root.render(<>
      <FontSizePopover editor={editor} />
      <LineHeightPopover editor={editor} />
      <TaskOverview tasks={[task]} stats={stats} />
      <TaskEmptyState type="no-tasks" />
    </>));
    for (const button of [...container.querySelectorAll("button")]) press(button);

    expect(shown()).toContain(i18n.t("editorToolbar.fontSizes.xLarge"));
    expect(shown()).toContain(i18n.t("editorToolbar.lineHeights.double"));
    expect(shown()).toContain(i18n.t("tasks.mascotLines.first"));
    expect(shown()).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it("新演示文稿里的示例文字用界面语言，中文界面不变", async () => {
    const texts = () => JSON.stringify([createDefaultPptDeck(), ...PPT_LAYOUTS.map((layout) => createSlide(layout.id))]);
    await i18n.changeLanguage("en");
    expect(texts()).not.toMatch(/[\u4e00-\u9fff]/);
    await i18n.changeLanguage("zh-CN");
    expect(texts()).toContain("演示文稿标题");
    expect(texts()).toContain("要点一：简明阐述核心信息");
  });

  it("中文界面保持原来的说法", async () => {
    await i18n.changeLanguage("zh-CN");
    act(() => root.render(<><FontSizePopover editor={editor} /><LineHeightPopover editor={editor} /></>));
    for (const button of [...container.querySelectorAll("button")]) press(button);
    for (const label of ["小", "标准", "大", "超大", "紧凑", "舒适", "宽松", "双倍"]) expect(shown()).toContain(label);
  });
});
