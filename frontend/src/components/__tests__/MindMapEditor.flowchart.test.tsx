// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFlowchartData } from "@/lib/diagram/flowData";
import { requestSearchLocate } from "@/lib/searchLocate";
import type { FlowDiagram, MindMapData } from "@/types";

const FLOW_ID = "11111111-1111-4111-8111-111111111111";
const TREE_ID = "22222222-2222-4222-8222-222222222222";
const { createNode, getMindMap, getMindMaps, updateMindMap, toastError } = vi.hoisted(() => ({
  createNode: vi.fn(),
  getMindMap: vi.fn(),
  getMindMaps: vi.fn(),
  updateMindMap: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  api: { getMindMap, getMindMaps, updateMindMap },
  getCurrentWorkspace: () => null,
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: { list: async () => ({ nodes: [] }), create: createNode } }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: toastError, info: vi.fn() } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh" } }) }));

import MindMapCenter from "@/components/MindMapEditor";
import { getCurrentMindMapAppRoute, subscribeMindMapAppPath } from "@/lib/mindMapDeepLink";

// 打开脑图靠地址跳转：外层（App.tsx）监听地址，把 id 传给编辑器。
function RoutedMindMapCenter() {
  const [route, setRoute] = React.useState(getCurrentMindMapAppRoute);
  React.useEffect(() => subscribeMindMapAppPath(() => setRoute(getCurrentMindMapAppRoute())), []);
  return <MindMapCenter documentMode={route.mindMapId !== null} routeMindMapId={route.mindMapId} />;
}

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.stubGlobal("ResizeObserver", class {
  observe() {}
  unobserve() {}
  disconnect() {}
});

const flow = (): FlowDiagram => ({
  version: 1,
  nodes: [
    { id: "a", shape: "process", x: 0, y: 0, width: 140, height: 56, text: "投料" },
    { id: "b", shape: "decision", x: 240, y: 0, width: 160, height: 88, text: "是否合格" },
  ],
  edges: [{ id: "e", from: { nodeId: "a", side: "right" }, to: { nodeId: "b", side: "left" }, label: "送检" }],
});
const maps: Record<string, { title: string; data: unknown }> = {
  [FLOW_ID]: { title: "工艺流程", data: createFlowchartData("工艺流程", flow()) },
  [TREE_ID]: { title: "普通脑图", data: { root: { id: "root", text: "中心", children: [] } } },
};

// 画布是懒加载的，先载入一次，后面每个用例才能在几个微任务内显示出来。
beforeAll(async () => { await import("@/components/flowchart/FlowchartCanvas"); });

describe("flowcharts in the mind map editor", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    getMindMap.mockImplementation(async (id: string) => ({
      id, title: maps[id].title, data: JSON.stringify(maps[id].data), updatedAt: "2026-12-12 10:00:00", canEdit: true,
    }));
    updateMindMap.mockImplementation(async (id: string, payload: { data?: string; title?: string }) => ({
      id, title: maps[id].title, data: payload.data, updatedAt: "2026-12-12 10:00:01",
    }));
    getMindMaps.mockResolvedValue([
      { id: FLOW_ID, title: "工艺流程", kind: "flowchart", userId: "u", workspaceId: null, createdAt: "2026-12-12 10:00:00", updatedAt: "2026-12-12 10:00:00" },
      { id: TREE_ID, title: "普通脑图", userId: "u", workspaceId: null, createdAt: "2026-12-12 10:00:00", updatedAt: "2026-12-12 10:00:00" },
    ]);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    window.history.replaceState(null, "", "/");
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  const render = (props: React.ComponentProps<typeof MindMapCenter>) => act(async () => {
    root.render(<MindMapCenter {...props} />);
    await vi.advanceTimersByTimeAsync(0);
  });
  const press = (key: string, options: KeyboardEventInit = {}) => act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
  });
  const buttonTitles = () => Array.from(host.querySelectorAll("button")).map((button) => button.title);

  it("shows the flowchart itself, not the placeholder for older clients", async () => {
    await render({ documentMode: true, routeMindMapId: FLOW_ID });
    expect(host.textContent).toContain("投料");
    expect(host.textContent).toContain("送检");
    expect(host.textContent).not.toContain("请升级到最新版本查看");
    expect(host.querySelectorAll("[data-mindmap-node-id]")).toHaveLength(0);
  });

  it("hides everything that only works on a mind map", async () => {
    await render({ documentMode: true, routeMindMapId: TREE_ID });
    const treeOnly = ["mindMap.outline", "mindMap.layoutRight", "mindMap.miniMap", "mindMap.exportMarkdown", "mindMap.importMarkdown"];
    expect(buttonTitles()).toEqual(expect.arrayContaining(treeOnly));
    expect(host.querySelector('[aria-label="tiptap.aiAssistant"]')).not.toBeNull();

    await render({ documentMode: true, routeMindMapId: FLOW_ID });
    for (const title of treeOnly) expect(buttonTitles()).not.toContain(title);
    expect(host.querySelector('[aria-label="tiptap.aiAssistant"]')).toBeNull();
    expect(host.textContent).not.toContain("mindMap.shortcutSibling");
  });

  it("never rewrites a flowchart through mind map shortcuts", async () => {
    await render({ documentMode: true, routeMindMapId: FLOW_ID });
    for (const key of ["Tab", "Enter", "Delete", "Backspace", "F2", " "]) await press(key);
    await press("v", { ctrlKey: true });
    await press("f", { ctrlKey: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(updateMindMap).not.toHaveBeenCalled();
  });

  it("offers XMind only for mind maps in the list menu", async () => {
    await render({});
    const openMenu = (title: string) => act(async () => {
      const entry = Array.from(host.querySelectorAll("*")).find((element) => element.childElementCount === 0 && element.textContent === title);
      entry!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await openMenu("普通脑图");
    expect(host.textContent).toContain("mindMap.downloadXmind");
    await openMenu("工艺流程");
    expect(host.textContent).toContain("mindMap.downloadPNG");
    expect(host.textContent).not.toContain("mindMap.downloadXmind");
  });

  it("refuses an XMind export when an older server does not say what the map is", async () => {
    getMindMaps.mockResolvedValue([
      { id: FLOW_ID, title: "工艺流程", userId: "u", workspaceId: null, createdAt: "2026-12-12 10:00:00", updatedAt: "2026-12-12 10:00:00" },
    ]);
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await render({});
    await act(async () => {
      const entry = Array.from(host.querySelectorAll("*")).find((element) => element.childElementCount === 0 && element.textContent === "工艺流程");
      entry!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    const item = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "mindMap.downloadXmind");
    await act(async () => { item!.click(); await vi.advanceTimersByTimeAsync(0); });
    expect(toastError).toHaveBeenCalledWith("diagram.flow.noXmind");
    expect(download).not.toHaveBeenCalled();
    download.mockRestore();
  });
});

type SavePayload = { data: string; title?: string; expectedUpdatedAt?: string };

describe("editing a flowchart", () => {
  let host: HTMLDivElement;
  let root: Root;
  /** 服务器上的那一份。 */
  let stored: { title: string; data: string; updatedAt: string; canEdit?: boolean };
  let clock: number;

  const conflict = () => Object.assign(new Error("已在其他窗口更新"), { status: 409, code: "MINDMAP_CONFLICT" });
  const tick = () => `2026-12-12 10:00:${String((clock += 1)).padStart(2, "0")}`;
  const serve = async (id: string, payload: SavePayload) => {
    if (payload.expectedUpdatedAt && payload.expectedUpdatedAt !== stored.updatedAt) throw conflict();
    stored = { ...stored, data: payload.data, updatedAt: tick() };
    return { id, ...stored };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    clock = 0;
    stored = { title: "工艺流程", data: JSON.stringify(createFlowchartData("工艺流程", flow())), updatedAt: tick() };
    getMindMap.mockImplementation(async (id: string) => ({ id, canEdit: true, ...stored }));
    getMindMaps.mockResolvedValue([]);
    updateMindMap.mockImplementation(serve);
    // jsdom 没有布局，给画布一个尺寸，才能判断粘贴位置是否在画面内。
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    window.history.replaceState(null, "", "/");
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const open = async (props: React.ComponentProps<typeof MindMapCenter> = { documentMode: true, routeMindMapId: FLOW_ID }) => {
    await act(async () => { root.render(<MindMapCenter {...props} />); });
    for (let i = 0; i < 20 && !host.querySelector("[data-flowchart-canvas]"); i += 1) await wait(1);
    await wait(10);
  };
  const canvas = () => host.querySelector<HTMLElement>("[data-flowchart-canvas]")!;
  const click = (selector: string) => act(async () => { host.querySelector<HTMLElement>(selector)!.click(); });
  const clickText = (text: string) => act(async () => {
    Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.includes(text))!.click();
  });
  const press = (key: string, options: KeyboardEventInit = {}) => act(async () => {
    canvas().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
  });
  const type = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  /** 点形状面板加一个处理框，打上文字。 */
  const addStep = async (text: string) => {
    await click("[data-flow-shape=process]");
    const input = host.querySelector<HTMLTextAreaElement>("[data-flow-text-editor] textarea")!;
    await type(input, text);
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  };
  const autosave = () => wait(1500);
  const banner = () => host.querySelector("[data-mindmap-save-conflict]");
  const savedPayload = (index: number) => updateMindMap.mock.calls[index][1] as SavePayload;
  const textsOf = (data: string) => (JSON.parse(data) as MindMapData).flow!.nodes.map((node) => node.text);

  it("saves the diagram with the version it was read at", async () => {
    const version = stored.updatedAt;
    await open();
    await addStep("称量");
    await autosave();
    expect(updateMindMap).toHaveBeenCalledTimes(1);
    expect(savedPayload(0).expectedUpdatedAt).toBe(version);
    expect(textsOf(stored.data)).toEqual(["投料", "是否合格", "称量"]);

    const next = stored.updatedAt;
    await addStep("包装");
    await autosave();
    expect(savedPayload(1).expectedUpdatedAt).toBe(next);
    expect(banner()).toBeNull();
  });

  it("stops and asks when someone else changed the content, and overwrites only when told to", async () => {
    await open();
    const theirs = createFlowchartData("工艺流程", { ...flow(), nodes: flow().nodes.map((node) => ({ ...node, text: `${node.text}（他人修改）` })) });
    stored = { ...stored, data: JSON.stringify(theirs), updatedAt: tick() };
    await addStep("我的步骤");
    await autosave();
    expect(banner()).not.toBeNull();
    expect(JSON.parse(stored.data)).toEqual(theirs);

    // 冲突没处理前不再自动保存，但本地内容还在。
    const calls = updateMindMap.mock.calls.length;
    await addStep("继续改");
    await autosave();
    expect(updateMindMap).toHaveBeenCalledTimes(calls);
    expect(host.textContent).toContain("继续改");

    await clickText("editorTaskAudit.mindMapEditor2");
    await wait(10);
    expect(textsOf(stored.data)).toEqual(["投料", "是否合格", "我的步骤", "继续改"]);
    expect(banner()).toBeNull();
    await addStep("恢复保存");
    await autosave();
    expect(textsOf(stored.data)).toContain("恢复保存");
  });

  it("can drop the local changes and load the latest content", async () => {
    await open();
    stored = { ...stored, data: JSON.stringify(createFlowchartData("工艺流程", { ...flow(), nodes: [{ ...flow().nodes[0], text: "最新内容" }], edges: [] })), updatedAt: tick() };
    await addStep("我的步骤");
    await autosave();
    await clickText("editorTaskAudit.mindMapEditor10");
    await wait(10);
    expect(banner()).toBeNull();
    expect(host.textContent).toContain("最新内容");
    expect(host.textContent).not.toContain("我的步骤");
    expect(textsOf(stored.data)).toEqual(["最新内容"]);
  });

  it("does not report a conflict when only the star, folder or title changed", async () => {
    await open();
    stored = { ...stored, updatedAt: tick() };
    await addStep("称量");
    await autosave();
    expect(updateMindMap).toHaveBeenCalledTimes(2);
    expect(banner()).toBeNull();
    expect(textsOf(stored.data)).toEqual(["投料", "是否合格", "称量"]);
  });

  it("does not mistake its own lost response for someone else's change", async () => {
    await open();
    updateMindMap.mockImplementationOnce(async (id: string, payload: SavePayload) => {
      await serve(id, payload);
      throw new TypeError("Failed to fetch");
    });
    await addStep("回应丢失");
    await autosave();
    expect(toastError).toHaveBeenCalled();
    await addStep("下一步");
    await autosave();
    expect(banner()).toBeNull();
    expect(textsOf(stored.data)).toEqual(["投料", "是否合格", "回应丢失", "下一步"]);
  });

  it("keeps mind maps saving the way they did before", async () => {
    stored = { ...stored, data: JSON.stringify(maps[TREE_ID].data) };
    await act(async () => { root.render(<MindMapCenter documentMode routeMindMapId={TREE_ID} />); });
    await wait(10);
    await act(async () => {
      host.querySelector("[data-mindmap-node-id=root]")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })); });
    await autosave();
    expect(updateMindMap).toHaveBeenCalled();
    expect(savedPayload(0)).not.toHaveProperty("expectedUpdatedAt");
  });

  it("undoes adding and naming a step as one change, then redoes it", async () => {
    await open();
    await addStep("称量");
    await press("z", { ctrlKey: true });
    await autosave();
    expect(textsOf(stored.data)).toEqual(["投料", "是否合格"]);
    await press("z", { ctrlKey: true, shiftKey: true });
    await autosave();
    expect(textsOf(stored.data)).toEqual(["投料", "是否合格", "称量"]);
    await press("z", { ctrlKey: true });
    await press("y", { ctrlKey: true });
    await autosave();
    expect(textsOf(stored.data)).toEqual(["投料", "是否合格", "称量"]);
  });

  it("copies between flowcharts and nudges with the arrow keys", async () => {
    await open();
    await addStep("称量");
    await press("c", { ctrlKey: true });
    await press("v", { ctrlKey: true });
    await press("ArrowRight", { shiftKey: true });
    await press("ArrowRight");
    await autosave();
    const nodes = (JSON.parse(stored.data) as MindMapData).flow!.nodes;
    expect(nodes.map((node) => node.text)).toEqual(["投料", "是否合格", "称量", "称量"]);
    expect(nodes[3].id).not.toBe(nodes[2].id);
    expect(nodes[3].x - nodes[2].x).toBe(31);
    // 两次微调合并成一步撤销。
    await press("z", { ctrlKey: true });
    await autosave();
    const undone = (JSON.parse(stored.data) as MindMapData).flow!.nodes;
    expect(undone[3].x - undone[2].x).toBe(20);
  });

  it("is read-only without edit permission", async () => {
    stored.canEdit = false;
    await open();
    expect(host.textContent).toContain("投料");
    expect(host.querySelector("[data-flow-palette]")).toBeNull();
    for (const key of ["Delete", "F2", "ArrowRight"]) await press(key);
    await press("v", { ctrlKey: true });
    await autosave();
    expect(updateMindMap).not.toHaveBeenCalled();
  });

  it("finds nodes and line labels, and lands on the hit when opened from global search", async () => {
    requestSearchLocate(FLOW_ID, "送检");
    await open();
    expect(host.querySelector('.react-flow__edge[data-id="e"]')!.getAttribute("class")).toContain("flow-match-active");
    const input = host.querySelector<HTMLInputElement>('input[placeholder="mindMap.searchNodes"]')!;
    await type(input, "是否");
    await wait(10);
    expect(host.querySelector('.react-flow__node[data-id="b"]')!.className).toContain("flow-match-active");
    expect(host.querySelector(".react-flow__edge.flow-match")).toBeNull();
  });

  it.each([
    ["blank-flowchart", "diagram.templates.untitledFlowchart", 0],
    ["serpentine", "diagram.templates.names.serpentine", 12],
  ])("creates a flowchart from the %s template", async (template, title, count) => {
    createNode.mockResolvedValue({ resourceId: FLOW_ID });
    await act(async () => { root.render(<RoutedMindMapCenter />); });
    await wait(10);
    await clickText("mindMapCardI18n.newMap");
    await clickText("diagram.templates.categories.flowchart");
    await act(async () => host.querySelector<HTMLElement>(`[data-diagram-template=${template}]`)!.click());
    await wait(10);
    expect(createNode).toHaveBeenCalledWith(expect.objectContaining({ nodeType: "mindmap", title }));
    const data = JSON.parse(savedPayload(0).data) as MindMapData;
    expect(data.kind).toBe("flowchart");
    expect(data.flow!.nodes).toHaveLength(count);
    expect(data.root.text).toContain(title);
    expect(canvas()).not.toBeNull();
  });
});
