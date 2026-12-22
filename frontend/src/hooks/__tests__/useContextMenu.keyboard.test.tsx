import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ContextMenu, { type ContextMenuItem } from "@/components/ContextMenu";
import { useContextMenu } from "@/hooks/useContextMenu";

vi.mock("@/store/AppContext", () => ({ useApp: () => ({ state: { notebooks: [] } }), useAppActions: () => ({}) }));
vi.mock("@/lib/api", () => ({ api: {} }));
vi.mock("@/lib/exportService", () => ({}));
vi.mock("@/lib/toast", () => ({ toast: {} }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh" } }) }));

const items: ContextMenuItem[] = [
  { id: "open", label: "打开" },
  { id: "locked", label: "不可用", disabled: true },
  { id: "more", label: "导出", children: [{ id: "md", label: "Markdown" }, { id: "image", label: "图片", children: [{ id: "png", label: "PNG" }] }] },
];
const action = vi.fn();
function Harness() {
  const { menu, menuRef, openMenu, closeMenu } = useContextMenu();
  return <>
    <button id="node" onContextMenu={(event) => openMenu(event, "n", "test")}>节点</button>
    <ContextMenu {...menu} items={items} menuRef={menuRef} onAction={(id) => { action(id); closeMenu(); }} />
  </>;
}

describe("键盘操作右键菜单", () => {
  let root: Root;
  let keyboard = true;
  const node = () => document.getElementById("node")!;
  const focused = () => document.activeElement?.textContent;
  async function open() {
    node().focus();
    await act(async () => { node().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  }
  async function press(key: string) {
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    keyboard = true;
    action.mockReset();
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, selector: string) {
      return selector === ":focus-visible" ? keyboard : matches.call(this, selector);
    });
    // jsdom 不做布局：只有窄屏那一份菜单在桌面宽度下不可见。
    vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
      return (this.closest(".sm\\:hidden") ? [] : [{}]) as unknown as DOMRectList;
    });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root.render(<Harness />));
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("焦点进入菜单，方向键跳过不可用项，回车执行，关闭后焦点回到原处", async () => {
    await open();
    expect(focused()).toBe("打开");
    await press("ArrowDown");
    expect(focused()).toBe("导出");
    await press("ArrowDown");
    expect(focused()).toBe("打开");
    await press("Enter");
    expect(action).toHaveBeenCalledWith("open");
    expect(document.activeElement).toBe(node());
  });

  it("向右进入子菜单，向左退回，Esc 关闭", async () => {
    await open();
    await press("End");
    await press("ArrowRight");
    expect(focused()).toBe("Markdown");
    await press("End");
    await press("ArrowRight");
    expect(focused()).toBe("PNG");
    await press("ArrowLeft");
    expect(focused()).toBe("图片");
    await press("ArrowLeft");
    expect(focused()).toBe("导出");
    expect(document.querySelector("[data-context-menu-submenu]")).toBeNull();
    await press("Escape");
    expect(document.querySelector("[data-context-menu-id]")).toBeNull();
    expect(document.activeElement).toBe(node());
  });

  it("鼠标打开时不移动焦点", async () => {
    keyboard = false;
    await open();
    expect(document.activeElement).toBe(node());
  });
});
