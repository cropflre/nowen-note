import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const scrollSearchMatchIntoViewMock = vi.fn<[opts?: unknown], number>(() => 320);

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => (typeof fallback === "string" ? fallback : _key),
  }),
}));

vi.mock("@/lib/searchMatchScroll", async () => {
  const actual = await vi.importActual<typeof import("@/lib/searchMatchScroll")>("@/lib/searchMatchScroll");
  return {
    ...actual,
    scrollSearchMatchIntoView: (...args: Parameters<typeof actual.scrollSearchMatchIntoView>) =>
      scrollSearchMatchIntoViewMock(...args),
  };
});

import { SearchReplacePanel, searchReplacePluginKey } from "../SearchReplacePanel";

function createFakeEditor(initialPluginState?: {
  query: string;
  matches: Array<{ from: number; to: number }>;
  activeIndex: number;
}) {
  let pluginState = initialPluginState ?? {
    query: "",
    matches: [],
    activeIndex: -1,
  };
  const dispatchedMetas: Array<Record<string, unknown>> = [];

  const view = {
    dom: document.createElement("div"),
    state: {
      selection: { from: 0, to: 0 },
      doc: { textBetween: () => "" },
      tr: {
        setMeta: (_key: unknown, meta: Record<string, unknown>) => ({ __meta: meta }),
      },
    },
    dispatch: vi.fn((tr: { __meta?: Record<string, unknown> }) => {
      const meta = tr.__meta;
      if (!meta) return;
      dispatchedMetas.push(meta);
      if (typeof meta.query === "string") {
        const q = meta.query;
        pluginState = q
          ? {
            query: q,
            matches: [
              { from: 10, to: 10 + q.length },
              { from: 80, to: 80 + q.length },
            ],
            activeIndex: typeof meta.activeIndex === "number" ? meta.activeIndex : 0,
          }
          : { query: "", matches: [], activeIndex: -1 };
      } else if (typeof meta.activeIndex === "number") {
        pluginState = { ...pluginState, activeIndex: meta.activeIndex };
      }
    }),
  };

  vi.spyOn(searchReplacePluginKey, "getState").mockImplementation(() => pluginState as never);

  return {
    editor: {
      view,
      get state() {
        return view.state;
      },
    } as never,
    dispatchedMetas,
  };
}

describe("SearchReplacePanel locate behavior", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    scrollSearchMatchIntoViewMock.mockClear();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("does not clear external search highlight when mounted closed", () => {
    const { editor, dispatchedMetas } = createFakeEditor({
      query: "外部搜索词",
      matches: [{ from: 10, to: 15 }],
      activeIndex: 0,
    });

    act(() => {
      root.render(<SearchReplacePanel editor={editor} open={false} onClose={() => {}} />);
    });

    expect(dispatchedMetas).toEqual([]);
  });

  it("locates on external open and clears decorations only when closing", () => {
    const { editor, dispatchedMetas } = createFakeEditor();
    act(() => {
      root.render(
        <SearchReplacePanel
          editor={editor}
          open={true}
          onClose={() => {}}
          initialQuery="定位关键词"
          locateRequestId={1}
        />,
      );
    });

    expect(scrollSearchMatchIntoViewMock).toHaveBeenCalled();
    expect(container.textContent).toContain("1/2");

    act(() => {
      root.render(
        <SearchReplacePanel
          editor={editor}
          open={false}
          onClose={() => {}}
          initialQuery="定位关键词"
          locateRequestId={1}
        />,
      );
    });

    expect(dispatchedMetas.at(-1)).toEqual({ query: "" });
  });

  it("auto-scrolls to the first match while typing a query in-document", () => {
    const { editor } = createFakeEditor();
    act(() => {
      root.render(<SearchReplacePanel editor={editor} open={true} onClose={() => {}} />);
    });

    scrollSearchMatchIntoViewMock.mockClear();
    const input = container.querySelector<HTMLInputElement>("input[type='text']");
    expect(input).not.toBeNull();
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      nativeSetter?.call(input, "目标段落");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(scrollSearchMatchIntoViewMock).toHaveBeenCalledTimes(1);
    expect(scrollSearchMatchIntoViewMock).toHaveBeenCalledWith(
      expect.objectContaining({
        match: { from: 10, to: 14 },
        behavior: "auto",
      }),
    );
  });
});
