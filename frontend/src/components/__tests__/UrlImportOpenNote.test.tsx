import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  urlImport: vi.fn(async () => ({ title: "公众号文章", noteId: "note-1", images: { downloaded: 2, failed: 0 } })),
  getNotebooks: vi.fn(async () => []),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/lib/api", () => ({ api: mocks }));
vi.mock("@/store/AppContext", () => ({ useApp: () => ({ state: { notebooks: [] } }), useAppActions: () => ({ setNotebooks: vi.fn(), refreshNotes: vi.fn() }) }));

import UrlImport from "@/components/UrlImport";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("导入公众号文章后点「打开笔记」，会关掉设置并打开那篇笔记", async () => {
  const events: string[] = [];
  const onClose = () => events.push("close-settings");
  const onOpen = (event: Event) => { event.preventDefault(); events.push(`open:${JSON.stringify((event as CustomEvent).detail)}`); };
  window.addEventListener("nowen:close-settings", onClose);
  window.addEventListener("nowen:open-note-link", onOpen);
  try {
    act(() => root.render(<UrlImport />));
    const input = container.querySelector<HTMLInputElement>("input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "https://mp.weixin.qq.com/s/abc");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent?.includes(label))!;
    await act(async () => { button("urlImport.import").click(); });
    act(() => button("urlImport.openNote").click());

    expect(mocks.urlImport).toHaveBeenCalledWith("https://mp.weixin.qq.com/s/abc", undefined);
    expect(events[0]).toBe("close-settings");
    expect(events[1]).toContain("note-1");
    expect(events).toHaveLength(2);
  } finally {
    window.removeEventListener("nowen:close-settings", onClose);
    window.removeEventListener("nowen:open-note-link", onOpen);
  }
});
