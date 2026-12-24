// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFlowchartData } from "@/lib/diagram/flowData";
import { toSavedTemplateData } from "@/lib/diagramTemplates";
import { MINDMAP_APPEARANCE_EVENT } from "@/lib/mindMapAppearance";
import type { FlowDiagram, MindMapData } from "@/types";

const SOURCE_ID = "11111111-1111-4111-8111-111111111111";
const TEMPLATE_ID = "22222222-2222-4222-8222-222222222222";
const NEW_ID = "33333333-3333-4333-8333-333333333333";
const { confirm, createNode, deleteMindMap, getMindMap, getMindMaps, listNodes, prompt, toastError, toastSuccess, updateMindMap } = vi.hoisted(() => ({
  confirm: vi.fn(),
  createNode: vi.fn(),
  deleteMindMap: vi.fn(),
  getMindMap: vi.fn(),
  getMindMaps: vi.fn(),
  listNodes: vi.fn(),
  prompt: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  updateMindMap: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  api: { deleteMindMap, getMindMap, getMindMaps, updateMindMap },
  getCurrentWorkspace: () => null,
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: { list: listNodes, create: createNode } }));
vi.mock("@/lib/toast", () => ({ toast: { success: toastSuccess, error: toastError, info: vi.fn() } }));
vi.mock("@/components/ui/confirm", () => ({ confirm, prompt }));
// 带上参数，才能看出标题有没有正确传进文案。
vi.mock("react-i18next", () => {
  const t = (key: string, options?: { title?: string }) => options?.title ? `${key}:${options.title}` : key;
  return { useTranslation: () => ({ t, i18n: { language: "zh" } }) };
});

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

const flow: FlowDiagram = {
  version: 1,
  nodes: [
    { id: "a", shape: "process", x: 0, y: 0, width: 140, height: 56, text: "投料" },
    { id: "b", shape: "process", x: 240, y: 0, width: 140, height: 56, text: "混合" },
  ],
  edges: [{ id: "e", from: { nodeId: "a", side: "right" }, to: { nodeId: "b", side: "left" } }],
};
const tree = (): MindMapData => ({ root: { id: "root", text: "主题", children: [{ id: "x", text: "分支", children: [] }] } });

beforeAll(async () => { await import("@/components/flowchart/FlowchartCanvas"); });

describe("diagram templates in the editor", () => {
  let host: HTMLDivElement;
  let root: Root;
  /** 服务器上的图。 */
  let stored: Record<string, { title: string; data: MindMapData; canEdit?: boolean }>;
  let capabilities: { canCreate: boolean; canDelete: boolean };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    stored = {
      [SOURCE_ID]: { title: "工艺流程", data: { ...createFlowchartData("工艺流程", flow), viewport: { x: 9, y: 9, zoom: 2 } } },
      [TEMPLATE_ID]: { title: "模板 · 车间流程", data: toSavedTemplateData(createFlowchartData("车间流程", flow)) },
    };
    capabilities = { canCreate: true, canDelete: true };
    getMindMap.mockImplementation(async (id: string) => {
      if (!stored[id]) throw Object.assign(new Error("脑图不存在"), { status: 404 });
      return { id, title: stored[id].title, data: JSON.stringify(stored[id].data), updatedAt: "2026-12-12 10:00:00", canEdit: stored[id].canEdit !== false };
    });
    getMindMaps.mockImplementation(async () => Object.entries(stored).map(([id, map]) => ({
      id, title: map.title, kind: map.data.kind, isTemplate: map.data.isTemplate ? 1 : 0,
      userId: "u", workspaceId: null, createdAt: "2026-12-12 10:00:00", updatedAt: "2026-12-12 10:00:00",
    })));
    updateMindMap.mockImplementation(async (id: string, payload: { data: string }) => {
      stored[id] = { ...stored[id], data: JSON.parse(payload.data) };
      return { id, title: stored[id].title, data: payload.data, updatedAt: "2026-12-12 10:00:01" };
    });
    deleteMindMap.mockImplementation(async (id: string) => { delete stored[id]; });
    createNode.mockImplementation(async ({ title }: { title: string }) => {
      stored[NEW_ID] = { title, data: { root: { id: "root", text: "中心主题", children: [] } } };
      return { resourceId: NEW_ID };
    });
    listNodes.mockImplementation(async () => ({ nodes: [
      { id: "folder", nodeType: "folder", resourceType: null, resourceId: null, parentId: null, title: "车间", access: { capabilities } },
      ...[SOURCE_ID, TEMPLATE_ID].map((id) => ({ id: `node-${id}`, nodeType: "mindmap", resourceType: "mindmap", resourceId: id, parentId: "folder", title: id, access: { capabilities } })),
    ] }));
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

  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const openMap = async (id: string) => {
    await act(async () => { root.render(<MindMapCenter documentMode routeMindMapId={id} />); });
    await wait(10);
  };
  const click = async (selector: string) => {
    const element = host.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`找不到 ${selector}`);
    await act(async () => element.click());
    await wait(10);
  };
  const openGallery = async (category: string) => {
    await act(async () => { root.render(<RoutedMindMapCenter />); });
    await wait(10);
    const create = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "mindMapCardI18n.newMap")!;
    await act(async () => create.click());
    await click(`[data-diagram-template-category=${category}]`);
  };
  const gallery = () => host.querySelector("[data-diagram-template-gallery]");

  it("copies the open diagram into a template beside it and leaves the original alone", async () => {
    prompt.mockResolvedValue(" 我的工艺模板 ");
    await openMap(SOURCE_ID);
    expect(host.querySelector("[data-diagram-template-badge]")).toBeNull();
    const before = JSON.stringify(stored[SOURCE_ID]);
    await click("[data-diagram-save-template]");
    expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ defaultValue: "diagram.templates.savedTitle:工艺流程" }));
    expect(createNode).toHaveBeenCalledWith({ parentId: "folder", nodeType: "mindmap", title: "我的工艺模板" });
    expect(updateMindMap.mock.calls.map(([id]) => id)).toEqual([NEW_ID]);
    expect(stored[NEW_ID].data).toMatchObject({ kind: "flowchart", isTemplate: true, flow });
    expect(stored[NEW_ID].data.viewport).toBeUndefined();
    expect(JSON.stringify(stored[SOURCE_ID])).toBe(before);
    expect(toastSuccess).toHaveBeenCalledWith("diagram.templates.saved");
  });

  it("lets a reader save a diagram they cannot change", async () => {
    stored[SOURCE_ID].canEdit = false;
    capabilities.canCreate = false;
    prompt.mockResolvedValue("我的工艺模板");
    await openMap(SOURCE_ID);
    await click("[data-diagram-save-template]");
    // 原目录不能新建，放到自己空间的根目录。
    expect(createNode).toHaveBeenCalledWith(expect.objectContaining({ parentId: null }));
    expect(stored[NEW_ID].data.isTemplate).toBe(true);
  });

  it("does nothing when the name prompt is cancelled", async () => {
    prompt.mockResolvedValue(null);
    await openMap(SOURCE_ID);
    await click("[data-diagram-save-template]");
    expect(createNode).not.toHaveBeenCalled();
  });

  it("does not leave an empty map behind when the content cannot be saved", async () => {
    prompt.mockResolvedValue("我的工艺模板");
    updateMindMap.mockRejectedValue(new Error("没有写入权限"));
    await openMap(SOURCE_ID);
    await click("[data-diagram-save-template]");
    expect(deleteMindMap).toHaveBeenCalledWith(NEW_ID);
    expect(toastError).toHaveBeenCalledWith("没有写入权限");
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("creates an ordinary diagram from a saved template and opens it", async () => {
    await openGallery("custom");
    const before = JSON.stringify(stored[TEMPLATE_ID]);
    await click(`[data-diagram-template="${TEMPLATE_ID}"]`);
    expect(createNode).toHaveBeenCalledWith({ parentId: null, nodeType: "mindmap", title: "车间流程" });
    expect(stored[NEW_ID].data).toMatchObject({ kind: "flowchart", flow });
    expect(stored[NEW_ID].data.isTemplate).toBeUndefined();
    expect(JSON.stringify(stored[TEMPLATE_ID])).toBe(before);
    expect(gallery()).toBeNull();
    expect(host.querySelector(`[data-mindmap-id="${NEW_ID}"]`)).not.toBeNull();
  });

  it("creates from a template that is open in the editor", async () => {
    await openMap(TEMPLATE_ID);
    expect(host.querySelector("[data-diagram-template-badge]")).not.toBeNull();
    expect(host.querySelector("[data-diagram-save-template]")).toBeNull();
    await click("[data-diagram-use-template]");
    expect(createNode).toHaveBeenCalledWith({ parentId: "folder", nodeType: "mindmap", title: "车间流程" });
    expect(stored[NEW_ID].data.isTemplate).toBeUndefined();
  });

  it("keeps the gallery open when a template can no longer be read", async () => {
    await openGallery("custom");
    delete stored[TEMPLATE_ID];
    await click(`[data-diagram-template="${TEMPLATE_ID}"]`);
    expect(createNode).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith("diagram.templates.createFailed");
    expect(gallery()).not.toBeNull();
  });

  it("shows the server's reason when creating is not allowed", async () => {
    createNode.mockRejectedValue(new Error("无权在此目录新建"));
    await openGallery("flowchart");
    await click("[data-diagram-template=org-chart]");
    expect(toastError).toHaveBeenCalledWith("无权在此目录新建");
    expect(updateMindMap).not.toHaveBeenCalled();
    expect(gallery()).not.toBeNull();
  });

  it("moves a template to trash only after confirming, and only with permission", async () => {
    const deleteButton = `[aria-label="diagram.templates.delete:模板 · 车间流程"]`;
    confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await openGallery("custom");
    await click(deleteButton);
    expect(deleteMindMap).not.toHaveBeenCalled();
    await click(deleteButton);
    expect(deleteMindMap).toHaveBeenCalledWith(TEMPLATE_ID);
    expect(host.textContent).toContain("diagram.templates.empty");
  });

  it("hides the delete button without permission", async () => {
    capabilities.canDelete = false;
    await openGallery("custom");
    expect(host.querySelector(`[data-diagram-template="${TEMPLATE_ID}"]`)).not.toBeNull();
    expect(host.querySelector(`[aria-label^="diagram.templates.delete:"]`)).toBeNull();
  });

  it("only closes the gallery with Escape when nothing is in progress", async () => {
    const escape = () => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    let answer: (accepted: boolean) => void = () => {};
    confirm.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await openGallery("custom");
    await click(`[aria-label^="diagram.templates.delete:"]`);
    await escape();
    expect(gallery()).not.toBeNull();
    await act(async () => answer(false));
    await escape();
    expect(gallery()).toBeNull();
  });

  it("follows a node style changed by the style control when editing, undoing and saving a template", async () => {
    stored[SOURCE_ID] = { title: "普通脑图", data: { ...tree(), appearance: { nodeStyle: "card" } } };
    prompt.mockResolvedValue("我的脑图模板");
    await openMap(SOURCE_ID);
    expect(host.querySelector(`[data-mindmap-id="${SOURCE_ID}"] [data-mindmap-node-id=root]`)).not.toBeNull();
    const changeStyle = (activeId: string, nodeStyle: string) => act(async () => {
      window.dispatchEvent(new CustomEvent(MINDMAP_APPEARANCE_EVENT, { detail: { activeId, nodeStyle } }));
    });
    const press = (key: string, options: KeyboardEventInit = {}) => act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
    });
    const saved = () => stored[SOURCE_ID].data;
    await changeStyle(SOURCE_ID, "minimal");
    await click("[data-mindmap-node-id=x]");
    await press("Delete");
    await wait(5000);
    expect(saved().root.children).toHaveLength(0);
    expect(saved().appearance).toEqual({ nodeStyle: "minimal" });
    await press("z", { ctrlKey: true });
    await wait(5000);
    expect(saved().root.children).toHaveLength(1);
    expect(saved().appearance).toEqual({ nodeStyle: "minimal" });
    // 别的图换样式，不影响这一张。
    await changeStyle(TEMPLATE_ID, "card");
    await click("[data-diagram-save-template]");
    expect(stored[NEW_ID].data).toMatchObject({ isTemplate: true, appearance: { nodeStyle: "minimal" } });
  });
});
