// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOverlayEscape } from "../useOverlayEscape";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Overlay({ open }: { open: boolean }) {
  const panelRef = useOverlayEscape<HTMLDivElement>(open, () => undefined);
  return open ? <div ref={panelRef} tabIndex={-1} data-panel /> : null;
}

let root: Root;
let editor: HTMLTextAreaElement;
const show = (open: boolean) => act(() => root.render(<Overlay open={open} />));
const pointer = (coarse: boolean) => vi.stubGlobal("matchMedia", (query: string) => ({ matches: coarse && query.includes("coarse") }));

beforeEach(() => {
  editor = document.body.appendChild(document.createElement("textarea"));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  editor.focus();
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

describe("浮层打开时的焦点", () => {
  it("手机上收起正文的键盘，关闭后也不再弹出来", () => {
    pointer(true);
    show(true);
    expect(document.activeElement).toBe(document.body);
    show(false);
    expect(document.activeElement).toBe(document.body);
  });

  it("电脑上焦点移进浮层，关闭后回到正文", () => {
    pointer(false);
    show(true);
    expect((document.activeElement as HTMLElement).dataset.panel).toBeDefined();
    show(false);
    expect(document.activeElement).toBe(editor);
  });
});
