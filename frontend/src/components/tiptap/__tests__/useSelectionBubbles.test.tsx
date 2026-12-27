import { act } from "react";
import { createRoot } from "react-dom/client";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSelectionBubbles } from "../useSelectionBubbles";

describe("selection bubble lifecycle", () => {
  const close = vi.fn();
  let editor: Editor;
  let root: ReturnType<typeof createRoot>;

  function Harness() {
    useSelectionBubbles({
      editor, isMobile: true,
      setBubble: close, setImageBubble: close, setLinkBubble: close, setTableBubble: close,
      setSelectedTextAction: close, formatPainterRef: { current: null }, linkHoverCloseTimer: { current: null },
    });
    return null;
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    close.mockClear();
    editor = new Editor({ extensions: [StarterKit] });
    root = createRoot(document.createElement("div"));
    act(() => root.render(<Harness />));
  });

  afterEach(() => {
    act(() => root.unmount());
    editor.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does not read a detached view if the note closes in the blur frame", () => {
    editor.view.dom.dispatchEvent(new FocusEvent("blur"));
    editor.unmount();
    vi.advanceTimersByTime(32);
    expect(close).not.toHaveBeenCalled();
  });

  it("does not close the next note's bubbles after the hook unmounts", () => {
    editor.view.dom.dispatchEvent(new FocusEvent("blur"));
    act(() => root.render(null));
    vi.advanceTimersByTime(32);
    expect(close).not.toHaveBeenCalled();
  });

  it("still closes the bubbles when a mounted editor loses focus", () => {
    editor.view.dom.dispatchEvent(new FocusEvent("blur"));
    vi.advanceTimersByTime(32);
    expect(close).toHaveBeenCalled();
  });
});
