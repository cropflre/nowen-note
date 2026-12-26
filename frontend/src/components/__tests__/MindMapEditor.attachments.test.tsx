// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFlowchartData } from "@/lib/diagram/flowData";
import { getCurrentNoteAppRoute } from "@/lib/noteDeepLink";
import type { FlowNode, MindMap, MindMapData, MindMapNode } from "@/types";

const TREE = "11111111-1111-4111-8111-111111111111";
const COPY = "22222222-2222-4222-8222-222222222222";
const FLOW = "33333333-3333-4333-8333-333333333333";
const TEAM_FLOW = "44444444-4444-4444-8444-444444444444";
const NOTE = "55555555-5555-4555-8555-555555555555";

const mocks = vi.hoisted(() => ({
  getMindMap: vi.fn(), updateMindMap: vi.fn(), upload: vi.fn(), get: vi.fn(), toastError: vi.fn(), toastInfo: vi.fn(),
}));
vi.mock("@/lib/api", () => ({
  api: {
    getMindMap: mocks.getMindMap,
    getMindMaps: async () => [],
    updateMindMap: mocks.updateMindMap,
    getNoteSlim: async () => ({ id: NOTE, title: "工艺说明" }),
    getNotes: async () => [{ id: NOTE, title: "工艺说明", updatedAt: "2026-12-12 08:00:00" }],
    getWorkspaceFeatures: async () => ({}),
    mindMapFiles: { upload: mocks.upload, get: mocks.get },
  },
  getCurrentWorkspace: () => "personal",
  resolveAttachmentUrl: (url: string) => url,
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: { list: async () => ({ nodes: [] }) } }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: mocks.toastError, info: mocks.toastInfo } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${Object.values(values).join("|")}` : key,
    i18n: { language: "zh" },
  }),
}));

import MindMapCenter from "@/components/MindMapEditor";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.stubGlobal("ResizeObserver", class {
  observe() {}
  unobserve() {}
  disconnect() {}
});

const uploaded = (id: string, filename: string) => ({
  id, filename, mimeType: "application/pdf", size: 1536, category: "file",
  url: `/api/attachments/${id}?exp=1&sig=secret`, accessUrls: { [id]: `/api/attachments/${id}?sig=secret` },
});
const contract = { id: "f1", name: "合同.pdf", mimeType: "application/pdf", size: 1536 };
const tree = (node: Partial<MindMapNode> = {}): MindMapData => ({
  root: { id: "root", text: "中心", children: [{ id: "n1", text: "资料", children: [], ...node }] },
});
const flow = (node: Partial<FlowNode> = {}) => createFlowchartData("工艺流程", {
  version: 1,
  nodes: [{ id: "a", shape: "process", x: 0, y: 0, width: 140, height: 56, text: "投料", ...node }],
  edges: [],
});

beforeAll(async () => { await import("@/components/flowchart/FlowchartCanvas"); });

describe("node attachments and linked notes", () => {
  let host: HTMLDivElement;
  let root: Root;
  let stored: Record<string, Partial<MindMap> & { data: string }>;
  const onRequestClose = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    window.history.replaceState(null, "", "/");
    stored = {
      [TREE]: { title: "普通脑图", workspaceId: null, data: JSON.stringify(tree()) },
      // 由同一个模板建出来的图，节点 id 完全一样。
      [COPY]: { title: "另一张脑图", workspaceId: null, data: JSON.stringify(tree()) },
      [FLOW]: { title: "工艺流程", workspaceId: null, data: JSON.stringify(flow()) },
      [TEAM_FLOW]: { title: "团队流程", workspaceId: "team", data: JSON.stringify(flow()) },
    };
    mocks.getMindMap.mockImplementation(async (id: string) => ({ id, canEdit: true, updatedAt: "2026-12-12 10:00:00", ...stored[id] }));
    mocks.updateMindMap.mockImplementation(async (id: string, payload: { data: string }) => {
      stored[id] = { ...stored[id], data: payload.data };
      return { id, updatedAt: "2026-12-12 10:00:00", ...stored[id] };
    });
    mocks.get.mockImplementation(async (id: string) => ({ id, mimeType: "image/png", url: "/signed/" + id }));
    mocks.upload.mockImplementation(async (_map: unknown, file: File) => uploaded(`id-${file.name}`, file.name));
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const wait = (ms = 10) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const autosave = () => wait(1500);
  const open = async (id: string, props: Partial<React.ComponentProps<typeof MindMapCenter>> = {}) => {
    await act(async () => { root.render(<MindMapCenter documentMode routeMindMapId={id} onRequestClose={onRequestClose} {...props} />); });
    for (let i = 0; i < 5; i += 1) await wait();
  };
  const click = (target: string | Element | null | undefined) => act(async () => {
    const element = typeof target === "string" ? document.querySelector(target) : target;
    element!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  const button = (text: string) => Array.from(document.querySelectorAll("button"))
    .find((element) => element.textContent?.includes(text) || element.getAttribute("aria-label")?.includes(text));
  const press = (target: Element, key: string, options: KeyboardEventInit = {}) => act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
  });
  const canvas = () => host.querySelector("[data-flowchart-canvas]")!;
  const panel = () => document.querySelector("[data-node-attachments]");
  const pick = (...names: string[]) => act(async () => {
    const input = document.querySelector<HTMLInputElement>('[data-node-attachments] input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: names.map((name) => new File(["data"], name)) });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  /** 选中脑图节点，从“更多”菜单里打开面板。 */
  const openTreePanel = async (label: string, nodeId = "n1") => {
    await click(`[data-mindmap-node-id="${nodeId}"]`);
    await click("[data-mindmap-floating-toolbar] .relative > button");
    await click(button(label));
    await wait();
  };
  const openFlowPanel = async (label: string, nodeId = "a") => {
    await click(`[data-id="${nodeId}"]`);
    await click(Array.from(host.querySelectorAll("[data-flow-node-toolbar] button")).find((element) => element.getAttribute("aria-label") === label));
    await wait();
  };
  const data = (id: string) => JSON.parse(stored[id].data) as MindMapData;
  const treeNode = (id: string) => data(id).root.children[0];
  const flowNode = (id: string) => data(id).flow!.nodes[0];

  it("DCC-002: reopens the selected map theme and preserves manual node colors", async () => {
    const style = { bg: "#123456", color: "#fff", border: "#123456" };
    const original = tree({ style, note: "保留备注", attachments: [contract] });
    original.theme = "Indigo";
    original.root.style = { bg: "#6366f1", color: "#fff", border: "#4f46e5" };
    stored[TREE].data = JSON.stringify(original);
    await open(TREE);
    await click("[data-mm-theme-button]");
    expect(document.querySelectorAll("[data-mm-choice]")).toHaveLength(12);
    const ocean = document.querySelector<HTMLButtonElement>('[data-mm-choice="Ocean"]')!;
    await act(async () => ocean.focus());
    expect(host.querySelector("[data-mm-editor]")?.getAttribute("data-mm-theme")).toBe("Ocean");
    await press(ocean, "Escape");
    await autosave();
    expect(mocks.updateMindMap).not.toHaveBeenCalled();
    expect(host.querySelector("[data-mm-editor]")?.getAttribute("data-mm-theme")).toBe("Indigo");
    await click("[data-mm-theme-button]");
    await click('[data-mm-choice="Ocean"]');
    await autosave();
    expect(data(TREE).root.style).toBeUndefined();
    expect(treeNode(TREE)).toEqual(original.root.children[0]);
    await open(COPY);
    await open(TREE);
    expect(host.querySelector("[data-mm-editor]")?.getAttribute("data-mm-theme")).toBe("Ocean");
    await click("[data-mm-theme-button]");
    await click('[data-mm-choice="Spectrum"]');
    await autosave();
    expect(data(TREE).theme).toBe("Spectrum");
    await click('button[title="mindMap.undo"]');
    await autosave();
    expect(data(TREE).theme).toBe("Ocean");
    expect(treeNode(TREE).style).toEqual(style);
  });

  it("does not expose theme changes on read-only maps or flowcharts", async () => {
    stored[TREE].canEdit = false;
    await open(TREE);
    expect(host.querySelector("[data-mm-theme-button]")).toBeNull();
    await click('[data-mindmap-node-id="n1"]');
    await click("[data-mindmap-floating-toolbar] .relative > button");
    expect(document.querySelector("[data-mm-open-themes]")).toBeNull();
    await open(FLOW);
    expect(host.querySelector("[data-mm-theme-button]")).toBeNull();
  });

  it("DCC-002: reopen a saved multiline branch note without losing earlier text", async () => {
    stored[TREE].data = JSON.stringify(tree({ note: "原有心得" }));
    await open(TREE);
    await openTreePanel("mindMap.setNote");
    const field = document.querySelector<HTMLTextAreaElement>("[data-diagram-popover] textarea")!;
    expect(field?.value).toBe("原有心得");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "原有心得\n**解法**");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("diagram.close"));
    await autosave();
    await open(COPY);
    await open(TREE);
    await openTreePanel("mindMap.setNote");
    expect(document.querySelector<HTMLTextAreaElement>("[data-diagram-popover] textarea")?.value).toBe("原有心得\n**解法**");
  });

  it("DCC-006: pasted images cannot attach to a different map with matching node ids", async () => {
    let finish!: (file: ReturnType<typeof uploaded>) => void;
    mocks.upload.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await open(TREE);
    await click('[data-mindmap-node-id="n1"]');
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [new File(["picture"], "题.png", { type: "image/png" })] } });
    await act(async () => { document.body.dispatchEvent(paste); });
    expect(paste.defaultPrevented).toBe(true);
    await open(COPY);
    await act(async () => { finish({ ...uploaded("file1", "题.png"), mimeType: "image/png" }); });
    await autosave();
    expect(treeNode(COPY).attachments).toBeUndefined();
    expect(mocks.toastError).toHaveBeenCalled();
  });

  it("pins a screenshot, hides and restores it, and reuses it in a Markdown note", async () => {
    await open(TREE);
    await click('[data-mindmap-node-id="n1"]');
    mocks.upload.mockResolvedValueOnce({ ...uploaded("pic", "原题.png"), mimeType: "image/png" });
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [new File(["picture"], "原题.png", { type: "image/png" })] } });
    await act(async () => { document.body.dispatchEvent(paste); });
    const preview = () => host.querySelector('[data-mindmap-node-id="n1"] img');
    expect(preview()?.getAttribute("src")).toBe("/signed/pic");
    await openTreePanel("mindMap.image");
    await click(button("mindMap.hideImage"));
    expect(preview()).toBeNull();
    await click(button("mindMap.showImage"));
    expect(preview()).not.toBeNull();
    await click(button("diagram.close"));
    await openTreePanel("mindMap.setNote");
    await click(document.querySelector("[data-diagram-popover] [data-insert-note-image]"));
    expect(document.querySelector("[data-diagram-popover] img")?.getAttribute("src")).toBe("/signed/pic");
    await autosave();
    const node = treeNode(TREE);
    expect(node.attachments).toHaveLength(1);
    expect(node.note).toBe(`![原题.png](#${node.attachments![0].noteKey})`);
    expect(stored[TREE].data).not.toMatch(/signed|secret/);
  });

  it("formats only the selected part of a title and previews Markdown without external images", async () => {
    stored[TREE].data = JSON.stringify(tree({ note: "**要点** ==注意== ![外链](https://example.org/file.png)" }));
    await open(TREE);
    await openTreePanel("mindMap.formatTitle");
    const field = document.querySelector<HTMLInputElement>("[data-diagram-popover] input[readonly]")!;
    field.setSelectionRange(1, 2);
    await click(button("tiptap.bold"));
    await click(button("tiptap.highlight"));
    await autosave();
    expect(treeNode(TREE)).toMatchObject({ text: "资料", textMarks: [{ start: 1, end: 2, bold: true, highlight: true }] });
    await click(button("diagram.close"));
    await click(host.querySelector('[aria-label="mindMap.setNote"]'));
    expect(document.querySelector("[data-diagram-popover] strong")?.textContent).toBe("要点");
    expect(document.querySelector("[data-diagram-popover] mark")?.textContent).toBe("注意");
    expect(document.querySelector("[data-diagram-popover] img")).toBeNull();
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it("does not upload pasted images in read-only maps", async () => {
    stored[TREE].canEdit = false;
    await open(TREE);
    await click('[data-mindmap-node-id="n1"]');
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [new File(["picture"], "题.png", { type: "image/png" })] } });
    await act(async () => { document.body.dispatchEvent(paste); });
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("attaches an upload to a mind map node and stores nothing that opens the file", async () => {
    await open(TREE);
    await openTreePanel("diagram.attachments.title");
    await pick("合同.pdf");
    await autosave();
    expect(mocks.upload.mock.calls[0][0]).toMatchObject({ id: TREE, workspaceId: null });
    expect(treeNode(TREE).attachments).toEqual([{ id: "id-合同.pdf", name: "合同.pdf", mimeType: "application/pdf", size: 1536 }]);
    expect(stored[TREE].data).not.toContain("sig=");
    expect(host.querySelector('[data-mindmap-node-id="n1"] [aria-label="diagram.attachments.view:合同.pdf"]')).not.toBeNull();

    await click(button("diagram.close"));
    expect(panel()).toBeNull();
    await press(document.body, "z", { ctrlKey: true });
    await autosave();
    expect(treeNode(TREE)).not.toHaveProperty("attachments");
  });

  it("attaches an upload to a flowchart node and shows it on the canvas", async () => {
    await open(FLOW);
    await openFlowPanel("diagram.attachments.title");
    await pick("合同.pdf");
    await autosave();
    expect(flowNode(FLOW).attachments).toEqual([{ id: "id-合同.pdf", name: "合同.pdf", mimeType: "application/pdf", size: 1536 }]);
    expect(host.querySelector('[data-id="a"]')!.textContent).toContain("合同.pdf");

    await click(button("diagram.close"));
    expect(panel()).toBeNull();
    await click('[aria-label="diagram.attachments.view:合同.pdf"]');
    expect(panel()!.textContent).toContain("合同.pdf");
    await click(button("diagram.attachments.remove:合同.pdf"));
    await autosave();
    expect(flowNode(FLOW)).not.toHaveProperty("attachments");
  });

  it.each([["mind map", TREE, COPY], ["flowchart", FLOW, TEAM_FLOW]])("never puts a late upload on another %s", async (_kind, from, to) => {
    let finish!: (value: unknown) => void;
    mocks.upload.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await open(from);
    if (from === TREE) await openTreePanel("diagram.attachments.title");
    else await openFlowPanel("diagram.attachments.title");
    await pick("迟到.pdf");
    await open(to);
    expect(panel()).toBeNull();
    await act(async () => finish(uploaded("late", "迟到.pdf")));
    await autosave();
    expect(mocks.toastError).toHaveBeenCalledWith("diagram.attachments.notAttached:迟到.pdf");
    expect(mocks.updateMindMap).not.toHaveBeenCalled();
    await open(from);
    expect(panel()).toBeNull();
  });

  it("does not write to a map after its editor is closed", async () => {
    let finish!: (value: unknown) => void;
    mocks.upload.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await open(TREE);
    await openTreePanel("diagram.attachments.title");
    await pick("迟到.pdf");
    await act(async () => root.render(null));
    await act(async () => finish(uploaded("late", "迟到.pdf")));
    await autosave();
    expect(mocks.toastError).toHaveBeenCalledWith("diagram.attachments.notAttached:迟到.pdf");
    expect(mocks.updateMindMap).not.toHaveBeenCalled();
  });

  it("keeps both the upload and the edits made while it was running", async () => {
    let finish!: (value: unknown) => void;
    mocks.upload.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await open(FLOW);
    await openFlowPanel("diagram.attachments.title");
    await pick("合同.pdf");
    await click(button("diagram.close"));
    await press(canvas(), "ArrowRight");
    // 上传刚完成、界面还没来得及重画，用户又动了一下节点。
    await act(async () => {
      finish(uploaded("f1", "合同.pdf"));
      await vi.advanceTimersByTimeAsync(0);
      canvas().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    await autosave();
    expect(flowNode(FLOW)).toMatchObject({ x: 2, attachments: [contract] });
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("lets readers open attachments but not change them", async () => {
    stored[TREE] = { ...stored[TREE], canEdit: false, data: JSON.stringify(tree({ attachments: [contract] })) };
    stored[FLOW] = { ...stored[FLOW], canEdit: false, data: JSON.stringify(flow({ attachments: [contract] })) };
    for (const id of [TREE, FLOW]) {
      await open(id);
      await click('[aria-label="diagram.attachments.view:合同.pdf"]');
      expect(panel()!.textContent).toContain("合同.pdf");
      expect(button("diagram.attachments.upload")).toBeUndefined();
      expect(button("diagram.attachments.remove")).toBeUndefined();
    }
  });

  it("explains when the space cannot take new attachments", async () => {
    stored[FLOW] = { ...stored[FLOW], attachmentsUnavailable: "WORKSPACE_SYNC_UNSUPPORTED" };
    await open(FLOW);
    await openFlowPanel("diagram.attachments.title");
    expect(panel()!.textContent).toContain("diagram.attachments.syncUnsupported");
  });

  it("leaves attachments behind when nodes are pasted into another space", async () => {
    stored[FLOW] = { ...stored[FLOW], data: JSON.stringify(flow({ attachments: [contract], link: `/notes/${NOTE}` })) };
    await open(FLOW);
    await click('[data-id="a"]');
    await press(canvas(), "c", { ctrlKey: true });
    await press(canvas(), "v", { ctrlKey: true });
    await autosave();
    expect(data(FLOW).flow!.nodes.map((node) => node.attachments)).toEqual([[contract], [contract]]);
    expect(mocks.toastInfo).not.toHaveBeenCalled();

    await open(TEAM_FLOW);
    await press(canvas(), "v", { ctrlKey: true });
    await autosave();
    expect(data(TEAM_FLOW).flow!.nodes).toHaveLength(2);
    expect(stored[TEAM_FLOW].data).not.toContain("f1");
    expect(mocks.toastInfo).toHaveBeenCalledWith("diagram.attachments.notPasted");
  });

  it.each([["mind map", TREE], ["flowchart", FLOW]])("links a %s node to a note, saves, and opens the note in the app", async (_kind, id) => {
    await open(id);
    if (id === TREE) await openTreePanel("mindMap.setLink");
    else await openFlowPanel("diagram.flow.link");
    await click(button("工艺说明"));
    expect(document.querySelector("[data-diagram-popover]")).toBeNull();

    // 还没自动保存就点开笔记：要先存好再离开。
    await click('[aria-label="diagram.link.openNote"]');
    await wait();
    expect((id === TREE ? treeNode(id) : flowNode(id)).link).toBe(`/notes/${NOTE}`);
    expect(onRequestClose).toHaveBeenCalledOnce();
    expect(getCurrentNoteAppRoute().noteId).toBe(NOTE);
    expect(host.querySelector('a[target="_blank"]')).toBeNull();
  });

  it("stays on the map when the save is blocked by a conflict and the user declines to leave", async () => {
    stored[FLOW] = { ...stored[FLOW], data: JSON.stringify(flow({ link: `/notes/${NOTE}` })) };
    const confirmLeave = vi.spyOn(window, "confirm").mockReturnValue(false);
    await open(FLOW);
    await click('[data-id="a"]');
    await press(canvas(), "ArrowRight");
    mocks.updateMindMap.mockRejectedValue(Object.assign(new Error("冲突"), { status: 409, code: "MINDMAP_CONFLICT" }));
    mocks.getMindMap.mockResolvedValue({ id: FLOW, canEdit: true, updatedAt: "2026-12-12 11:00:00", data: JSON.stringify(flow({ text: "别人改的" })) });
    await click('[aria-label="diagram.link.openNote"]');
    await wait();
    expect(confirmLeave).toHaveBeenCalledOnce();
    expect(onRequestClose).not.toHaveBeenCalled();
    expect(getCurrentNoteAppRoute().matched).toBe(false);
  });
});
