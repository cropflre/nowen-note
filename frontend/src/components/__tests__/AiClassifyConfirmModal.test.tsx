// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiClassifyConfirmModal } from "@/components/noteList/AiClassifyConfirmModal";
import "@/i18n";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const plan = [{ noteId: "n1", noteTitle: "周报", fromNotebookName: "收件箱", toNotebookName: "工作", confidence: 0.9, checked: true }];
const onCancel = vi.fn();
let root: Root;
const render = (current: typeof plan | null) => act(() => root.render(
  <AiClassifyConfirmModal plan={current} onCancel={onCancel} onToggle={vi.fn()} onToggleAll={vi.fn()} onConfirm={vi.fn()} />,
));

beforeEach(() => { root = createRoot(document.body.appendChild(document.createElement("div"))); });
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; onCancel.mockReset(); });

describe("AI 批量归类确认面板", () => {
  it("扫描完成后能弹出来，取消后能收起", () => {
    render(null);
    expect(document.body.textContent).not.toContain("周报");
    render(plan);
    expect(document.body.textContent).toContain("周报");
    render(null);
    expect(document.body.textContent).not.toContain("周报");
  });

  it("手机返回键取消这一次归类，没有弹出时不占用返回键", () => {
    render(null);
    expect(consumeMobileBack()).toBe(false);
    render(plan);
    expect(consumeMobileBack()).toBe(true);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
