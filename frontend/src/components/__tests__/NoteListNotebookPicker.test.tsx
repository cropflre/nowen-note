// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";
import { rememberLastMoveNotebook } from "@/lib/moveNoteMemory";
import type { Notebook } from "@/types";
import { MoveNoteModal } from "../noteList/MoveNoteModal";
import { NotebookPickerModal } from "../noteList/NotebookPickerModal";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const folder = (id: string, name: string, parentId?: string, workspaceId?: string) =>
  ({ id, name, parentId, workspaceId }) as Notebook;
const folders = [folder("a", "Alpha"), folder("b", "Beta"), folder("one", "草稿", "a"), folder("two", "草稿", "b")];

describe("笔记列表的目录选择", () => {
  const dialogMethods = Object.getOwnPropertyDescriptors(HTMLDialogElement.prototype);
  let host: HTMLDivElement;
  let root: Root;
  const close = vi.fn();
  const pick = vi.fn();
  const submit = () => Array.from(host.querySelectorAll("button")).find(
    button => ["common.confirm", "noteList.moveButton"].includes(button.textContent || ""),
  )!;
  const move = (notebooks: Notebook[]) => act(async () => root.render(
    <MoveNoteModal isOpen currentNotebookId="a" noteTitle="笔记" notebooks={notebooks}
      sourceWorkspaceId={null} onClose={close} onMove={pick} />,
  ));
  const search = async (query: string) => {
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(input).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    // jsdom 尚未实现 dialog 的顶层显示，模拟方法仅作用于本用例。
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
      close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    localStorage.clear();
    vi.clearAllMocks();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    for (const key of ["showModal", "close"] as const) {
      if (dialogMethods[key]) Object.defineProperty(HTMLDialogElement.prototype, key, dialogMethods[key]);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, key);
    }
    localStorage.clear();
    vi.unstubAllGlobals();
    expect(consumeMobileBack()).toBe(false);
  });

  it("新建时可以按上级路径区分同名目录，确认后仅使用所选 ID", async () => {
    await act(async () => root.render(<NotebookPickerModal isOpen notebooks={folders} onPick={pick} onClose={close} />));
    await search(" 草稿 ");
    expect(host.textContent).toContain("Alpha");
    expect(host.textContent).toContain("Beta");
    await search("beta / 草稿");
    const matches = host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]");
    expect(matches).toHaveLength(1);
    await act(async () => matches[0].click());
    await act(async () => submit().click());
    expect(pick).toHaveBeenCalledWith("two");
  });

  it("Android 返回先清除筛选，再关闭弹窗，不穿透到笔记列表", async () => {
    await move(folders);
    await search("missing");
    expect(submit().disabled).toBe(true);
    await act(async () => { expect(consumeMobileBack()).toBe(true); });
    expect(close).not.toHaveBeenCalled();
    expect(host.querySelector("input")?.value).toBe("");
    await act(async () => { expect(consumeMobileBack()).toBe(true); });
    expect(close).toHaveBeenCalledTimes(1);
    expect(pick).not.toHaveBeenCalled();
  });

  it("当前目录禁止移动到自身，但仍可独立折叠和展开子目录", async () => {
    await move(folders);
    const toggle = host.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    expect(toggle).not.toBeNull();
    expect(toggle.disabled).toBe(false);
    expect(host.querySelector<HTMLButtonElement>("button[aria-pressed]")?.disabled).toBe(true);
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelectorAll("button[aria-pressed]")).toHaveLength(3);
    expect(submit().disabled).toBe(true);
  });

  it("DCC-006: 搜索不能越过工作区，记住的移动目标被过滤或移除后不能提交", async () => {
    rememberLastMoveNotebook(null, "b");
    const choices = [...folders, folder("other", "Other", undefined, "team")];
    await move(choices);
    expect(submit().disabled).toBe(false);
    await search("Other");
    expect(host.textContent).not.toContain("Other");
    expect(submit().disabled).toBe(true);
    await search("");
    await move(choices.filter(n => n.id !== "b"));
    expect(submit().disabled).toBe(true);
    await act(async () => submit().click());
    expect(pick).not.toHaveBeenCalled();
  });

  it("横屏键盘压缩空间时收起标题行，保留搜索、关闭与确认，恢复后仍选中原目录", async () => {
    const viewport = Object.assign(new EventTarget(), { width: 720, height: 360, offsetTop: 0, offsetLeft: 0 });
    vi.stubGlobal("visualViewport", viewport);
    const resize = (height: number) => act(async () => {
      viewport.height = height;
      viewport.dispatchEvent(new Event("resize"));
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
    await move(folders);
    const input = host.querySelector("input")!;
    input.focus();
    await search("beta / 草稿");
    await resize(180);
    expect(host.querySelector("h2")).toBeNull();
    expect(host.querySelector("dialog")?.getAttribute("aria-label")).toBe("noteList.moveNote");
    expect(host.querySelector('button[aria-label="common.close"]')).not.toBeNull();
    expect(document.activeElement).toBe(input);
    await act(async () => host.querySelector<HTMLButtonElement>("button[aria-pressed]")!.click());
    expect(submit().disabled).toBe(false);
    await resize(360);
    expect(host.querySelector("h2")?.textContent).toBe("noteList.moveNote");
    expect(input.value).toBe("beta / 草稿");
    await act(async () => submit().click());
    expect(pick).toHaveBeenCalledWith("two");
  });

  it("Android 先缩小 WebView 再通知键盘高度时，弹窗用满剩余高度", async () => {
    const viewport = Object.assign(new EventTarget(), { width: 411, height: 905, offsetTop: 0, offsetLeft: 0 });
    vi.stubGlobal("visualViewport", viewport);
    vi.stubGlobal("innerHeight", 905);
    const html = document.documentElement;
    const settle = () => act(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
    try {
      await move(folders);
      vi.stubGlobal("innerHeight", 608);
      viewport.height = 608;
      window.dispatchEvent(new Event("resize"));
      await settle();
      html.dataset.keyboard = "open";
      html.style.setProperty("--keyboard-height", "297px");
      await settle();
      expect(host.querySelector("dialog")?.style.height).toBe("608px");
    } finally {
      delete html.dataset.keyboard;
      html.style.removeProperty("--keyboard-height");
    }
  });

  it("键盘弹出时以可见视口定位，不重复扣除键盘高度", async () => {
    vi.stubGlobal("visualViewport", Object.assign(new EventTarget(), {
      width: 360, height: 320, offsetTop: 20, offsetLeft: 0,
    }));
    vi.stubGlobal("innerHeight", 720);
    const html = document.documentElement;
    html.dataset.keyboard = "open";
    html.style.setProperty("--keyboard-height", "380px");
    try {
      await move(folders);
      expect(host.querySelector("dialog")?.style.height).toBe("320px");
      expect(host.querySelector("dialog")?.style.top).toBe("20px");
    } finally {
      delete html.dataset.keyboard;
      html.style.removeProperty("--keyboard-height");
    }
  });
});
