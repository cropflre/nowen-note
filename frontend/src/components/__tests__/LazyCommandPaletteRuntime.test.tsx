import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LazyCommandPaletteRuntime from "../common/LazyCommandPaletteRuntime";

vi.mock("../common/CommandPalette", () => ({ default: () => <input aria-label="palette" autoFocus /> }));

let root: ReturnType<typeof createRoot>;
const opened = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  opened.mockReset();
  window.addEventListener("nowen:open-command-palette", opened);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(<LazyCommandPaletteRuntime open={false} onClose={vi.fn()} />));
});
afterEach(() => {
  act(() => root.unmount());
  window.removeEventListener("nowen:open-command-palette", opened);
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const press = (target: EventTarget) => target.dispatchEvent(
  new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true, cancelable: true }),
);

// The production build renders this shell instead of CommandPalette (vite.config.ts alias).
describe("LazyCommandPaletteRuntime", () => {
  it("opens the palette from the keyboard while the palette itself is not loaded", () => {
    press(document.body);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("returns the focus to where it was when the palette closes", async () => {
    const button = document.body.appendChild(document.createElement("button"));
    button.focus();
    await act(async () => root.render(<LazyCommandPaletteRuntime open onClose={vi.fn()} />));
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("palette"));
    act(() => root.render(<LazyCommandPaletteRuntime open={false} onClose={vi.fn()} />));
    expect(document.activeElement).toBe(button);
  });

  it("leaves the shortcut to the editor, which uses it for links", () => {
    const editor = document.body.appendChild(document.createElement("div"));
    editor.setAttribute("contenteditable", "true");
    Object.defineProperty(editor, "isContentEditable", { value: true });
    press(editor);
    expect(opened).not.toHaveBeenCalled();
  });
});
