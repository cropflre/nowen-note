// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MindMapData } from "@/types";

const MAP_ID = "11111111-1111-4111-8111-111111111111";
const { getMindMap, getMindMaps, updateMindMap, toastError } = vi.hoisted(() => ({
  getMindMap: vi.fn(),
  getMindMaps: vi.fn(),
  updateMindMap: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  api: { getMindMap, getMindMaps, updateMindMap },
  getCurrentWorkspace: () => null,
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: { list: async () => ({ nodes: [] }) } }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: toastError, info: vi.fn() } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh" } }) }));

import MindMapCenter from "@/components/MindMapEditor";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.stubGlobal("ResizeObserver", class {
  observe() {}
  disconnect() {}
});

const mapData = (): MindMapData => ({
  root: {
    id: "root",
    text: "原料药",
    children: [
      { id: "a", text: "溶解釜", children: [{ id: "a1", text: "过滤", children: [] }] },
      { id: "b", text: "结晶釜", children: [] },
      { id: "c", text: "离心机", children: [] },
    ],
  },
  relations: [
    { id: "styled", fromId: "a", toId: "b", label: "转移", route: "orthogonal", fromSide: "right", toSide: "right" },
    { id: "legacy", fromId: "a1", toId: "c" },
  ],
  boundaries: [{ id: "box", nodeIds: ["a", "b", "c"], color: "#22c55e" }, { id: "pair", nodeIds: ["a1", "c"], color: "#ef4444" }],
  viewport: { x: 0, y: 0, zoom: 1, userSet: true },
});

describe("mind map markers, relations and boundaries", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    getMindMaps.mockResolvedValue([]);
    getMindMap.mockResolvedValue({ id: MAP_ID, title: "原料药", data: JSON.stringify(mapData()), updatedAt: "2026-12-12 10:00:00" });
    updateMindMap.mockImplementation(async (id: string, payload: { data?: string; title?: string }) => ({
      id, title: "原料药", data: payload.data, updatedAt: "2026-12-12 10:00:01",
    }));
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(<MindMapCenter documentMode routeMindMapId={MAP_ID} />);
      await Promise.resolve();
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  const click = (element: Element | null | undefined) => act(async () => {
    expect(element).toBeTruthy();
    element!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  // jsdom 不会像浏览器一样从 Ctrl+C/X/V 自动派发剪贴板事件。
  const clipboardEvent = (type: "cut" | "copy" | "paste") => act(async () => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { setData: vi.fn(), files: [] } });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
  const press = (key: string, options: KeyboardEventInit = {}, target: EventTarget = document.body) => act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
  });
  const node = (id: string) => host.querySelector(`div[data-mindmap-node-id="${id}"]`);
  const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const relationHit = (id: string) => host.querySelector(`[data-mindmap-relation-id="${id}"]`);
  /** 等自动保存发出，返回最后一次写给服务端的数据。 */
  const saved = async (): Promise<MindMapData> => {
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    const payload = updateMindMap.mock.calls.at(-1)?.[1] as { data: string };
    return JSON.parse(payload.data);
  };
  const relation = (data: MindMapData, id: string) => data.relations?.find((item) => item.id === id);

  it("tracks the selected branch across canvas, outline and minimap without changing saved data", async () => {
    await click(node("a1"));
    const tone = (id: string) => node(id)?.closest("[data-mm-tone]")?.getAttribute("data-mm-tone");
    expect(tone("a")).toBeTruthy();
    expect(tone("a1")).toBe(tone("a"));
    expect(tone("b")).not.toBe(tone("a"));
    expect(host.querySelectorAll("[data-mm-edge][data-active=true]")).toHaveLength(2);
    expect(host.querySelector('[data-mm-mini="a1"]')?.getAttribute("data-mm-tone")).toBe(tone("a"));
    await click(host.querySelector('button[title="mindMap.outline"]'));
    expect(host.querySelector('[data-mm-outline="a1"]')?.getAttribute("data-mm-tone")).toBe(tone("a"));
    await click(host.querySelector('[data-mm-outline="b"]'));
    expect(node("b")?.getAttribute("data-selected")).toBe("true");
    expect(node("a1")?.getAttribute("data-selected")).toBe("false");
    expect(host.querySelectorAll("[data-mm-edge][data-active=true]")).toHaveLength(1);
    expect(host.querySelector('[data-mm-edge="b"]')?.getAttribute("data-active")).toBe("true");
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(updateMindMap).not.toHaveBeenCalled();
  });

  it("keeps wheel and keyboard actions inside the node menu and returns focus on Escape", async () => {
    await click(node("a"));
    const more = button("common.more")!;
    await click(more);
    const action = host.querySelector("[data-mindmap-convert-tasks]")!;
    const wheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 65 });
    await act(async () => { action.dispatchEvent(wheel); });
    expect(wheel.defaultPrevented).toBe(false);
    await press("Enter", {}, action);
    expect(node("a")?.querySelector("input")).toBeNull();
    await press("Escape");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(more);
    expect(button("mindMap.addChild")).toBeTruthy();
    expect(button("mindMap.addSibling")).toBeTruthy();
    await click(node("root"));
    expect(button("mindMap.addSibling")).toBeNull();
  });

  it("toggles markers from the panel and keeps it open for further picks", async () => {
    await click(node("a"));
    await click(button("mindMap.markers"));
    const marker = (id: string) => document.querySelector(`[data-diagram-popover] [data-marker-id="${id}"]`);
    await click(marker("priority:1"));
    await click(marker("priority:3"));
    await click(marker("emoji:🚀"));
    expect(marker("priority:3")?.getAttribute("aria-pressed")).toBe("true");
    expect(marker("priority:1")?.getAttribute("aria-pressed")).toBe("false");
    expect((await saved()).root.children[0].markers).toEqual(["priority:3", "emoji:🚀"]);
    expect(node("a")?.querySelectorAll("svg")).toHaveLength(2);

    // Esc 只关面板，节点仍保持选中。
    await press("Escape");
    expect(document.querySelector("[data-diagram-popover]")).toBeNull();
    expect(button("mindMap.markers")).not.toBeNull();
  });

  it("explains the limit instead of silently ignoring the ninth marker", async () => {
    await click(node("a"));
    await click(button("mindMap.markers"));
    const ids = ["flag:red", "flag:blue", "flag:green", "star:red", "star:blue", "done", "todo", "pin", "warning"];
    for (const id of ids) await click(document.querySelector(`[data-marker-id="${id}"]`));
    expect((await saved()).root.children[0].markers).toEqual(ids.slice(0, 8));
    expect(toastError).toHaveBeenCalledWith("diagram.markers.limit");
  });

  it("restyles the selected relation from the toolbar", async () => {
    await click(relationHit("legacy"));
    await click(button("diagram.line.orthogonal"));
    await click(button("diagram.line.solid"));
    await click(button("diagram.line.arrow"));
    await click(button("diagram.line.arrowBoth"));
    await click(button("diagram.line.color"));
    await click(button("diagram.colors.red"));
    await click(button("diagram.line.sides"));
    await click(button("diagram.line.fromSide diagram.line.sideTop"));
    await click(button("diagram.line.toSide diagram.line.sideTop"));
    expect(relation(await saved(), "legacy")).toEqual({
      id: "legacy", fromId: "a1", toId: "c",
      route: "orthogonal", line: "solid", arrow: "both", color: "#ef4444", fromSide: "top", toSide: "top",
    });
    await click(button("diagram.line.fromSide diagram.line.sideAuto"));
    expect(relation(await saved(), "legacy")).not.toHaveProperty("fromSide");
  });

  it("saves the typed label on Enter and drops it on Escape", async () => {
    await click(relationHit("styled"));
    const input = () => document.querySelector<HTMLInputElement>('input[aria-label="diagram.line.label"]')!;
    const type = (value: string) => act(async () => {
      input().focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input().value).toBe("转移");
    await type("转移溢流，溢流设置为不许发生");
    await press("Enter", {}, input());
    expect(relation(await saved(), "styled")?.label).toBe("转移溢流，溢流设置为不许发生");

    const saves = updateMindMap.mock.calls.length;
    await type("不要保存");
    await press("Escape", {}, input());
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(updateMindMap.mock.calls.length).toBe(saves);
    expect(input().value).toBe("转移溢流，溢流设置为不许发生");
  });

  it("commits the label when the user clicks the empty canvas", async () => {
    await click(relationHit("styled"));
    const input = document.querySelector<HTMLInputElement>('input[aria-label="diagram.line.label"]')!;
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "回流");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const canvas = host.querySelector('[data-mindmap-canvas-svg="true"]')!.parentElement!;
    canvas.setPointerCapture = vi.fn();
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(document.querySelector("[data-diagram-line-toolbar]")).toBeNull();
    expect(relation(await saved(), "styled")?.label).toBe("回流");
  });

  it("drags the elbow in canvas units with a single undo step", async () => {
    await click(relationHit("styled"));
    const handle = host.querySelector('[data-mindmap-relation-bend="true"]')!;
    // 手柄会跟着指针走，所以移动和松手事件的目标就是手柄自己，必须能冒泡到 window。
    const pointer = (type: string, clientX: number) => act(async () => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY: 0 });
      Object.defineProperty(event, "pointerId", { value: 7 });
      handle.dispatchEvent(event);
    });
    await pointer("pointerdown", 100);
    await pointer("pointermove", 130);
    await pointer("pointermove", 160);
    await pointer("pointerup", 160);
    expect(relation(await saved(), "styled")?.bend).toBe(60);
    await press("z", { ctrlKey: true });
    expect(relation(await saved(), "styled")).not.toHaveProperty("bend");
  });

  it("deletes the selected line or boundary, never the nodes", async () => {
    await click(node("a"));
    await click(relationHit("styled"));
    await press("Delete");
    let data = await saved();
    expect(data.relations?.map((item) => item.id)).toEqual(["legacy"]);
    expect(data.root.children).toHaveLength(3);

    await click(host.querySelector('[data-mindmap-boundary-id="box"]'));
    await press("Backspace");
    data = await saved();
    expect(data.boundaries?.map((item) => item.id)).toEqual(["pair"]);
    expect(data.root.children).toHaveLength(3);
    // 没有选中任何东西时，删除键不再起作用。
    const saves = updateMindMap.mock.calls.length;
    await press("Delete");
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(updateMindMap.mock.calls.length).toBe(saves);
  });

  it("cleans up references when a node is deleted and restores everything with one undo", async () => {
    await click(node("a"));
    await press("Delete");
    let data = await saved();
    expect(data.root.children.map((item) => item.id)).toEqual(["b", "c"]);
    // a 和它的子节点 a1 都没了：两条线都失效，"pair" 只剩一个节点。
    expect(data.relations).toEqual([]);
    expect(data.boundaries).toEqual([{ id: "box", nodeIds: ["b", "c"], color: "#22c55e" }]);

    await press("z", { ctrlKey: true });
    data = await saved();
    expect(data.root).toEqual(mapData().root);
    expect(data.relations).toEqual(mapData().relations);
    expect(data.boundaries).toEqual(mapData().boundaries);
  });

  it("deletes a node from the toolbar menu, for phones without a Delete key", async () => {
    const menuItem = (label: string) => [...host.querySelectorAll("[data-mindmap-floating-toolbar] button")].find((item) => item.textContent?.includes(label));
    await click(node("root"));
    await click(button("common.more"));
    expect(menuItem("mindMap.copyNode")).toBeTruthy();
    expect(menuItem("mindMap.deleteNode")).toBeUndefined();
    await click(node("a"));
    if (!menuItem("mindMap.deleteNode")) await click(button("common.more"));
    await click(menuItem("mindMap.deleteNode"));
    const data = await saved();
    expect(data.root.children.map((item) => item.id)).toEqual(["b", "c"]);
    expect(data.relations).toEqual([]);
  });

  it("removes stale references after cut and paste", async () => {
    await click(node("a"));
    await clipboardEvent("cut");
    await click(node("c"));
    await clipboardEvent("paste");
    const data = await saved();
    expect(data.root.children.map((item) => item.id)).toEqual(["b", "c"]);
    expect(data.root.children[1].children[0].text).toBe("溶解釜");
    expect(data.relations).toEqual([]);
  });

  it("selects a new relation so it can be edited right away", async () => {
    await click(node("b"));
    const more = Array.from(host.querySelectorAll('[data-mindmap-floating-toolbar] .relative > button'))[0];
    await click(more);
    await click(Array.from(host.querySelectorAll("button")).find((item) => item.textContent?.includes("mindMap.addRelation")));
    await click(node("c"));
    expect(document.querySelector("[data-diagram-line-toolbar]")).not.toBeNull();
    const created = (await saved()).relations!.find((item) => item.fromId === "b")!;
    expect(created).toEqual({ id: created.id, fromId: "b", toId: "c" });
  });
});
