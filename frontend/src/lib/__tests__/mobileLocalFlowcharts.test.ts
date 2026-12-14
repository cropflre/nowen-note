// @vitest-environment jsdom

import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { createFlowchartData } from "@/lib/diagram/flowData";
import { createDataFromSavedTemplate, toSavedTemplateData } from "@/lib/diagramTemplates";
import { knowledgeTreeApi } from "@/lib/knowledgeTreeApi";
import { installMobileLocalFirstBridge } from "@/lib/mobileLocalFirstBridge";
import { openNativeDatabase, type NativeDatabase } from "@/lib/nativeDatabase";
import type { NativeLocalRepository } from "@/lib/nativeLocalRepository";

const fixture = vi.hoisted(() => ({ raw: undefined as unknown as DatabaseSync }));
const { DatabaseSync: SQLiteDatabase } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } }));
vi.mock("@capacitor-community/sqlite", () => ({
  CapacitorSQLite: {},
  SQLiteConnection: class {
    async checkConnectionsConsistency() { return { result: true }; }
    async isConnection() { return { result: false }; }
    async closeConnection() {}
    async createConnection() {
      return {
        isDBOpen: async () => ({ result: true }),
        close: async () => {},
        execute: async (sql: string) => { fixture.raw.exec(sql); return {}; },
        run: async (sql: string, values: never[] = []) => ({ changes: fixture.raw.prepare(sql).run(...values) }),
        query: async (sql: string, values: never[] = []) => ({ values: fixture.raw.prepare(sql).all(...values) }),
      };
    }
  },
}));

const flowchart = createFlowchartData("工艺流程", {
  version: 1,
  nodes: [
    { id: "a", shape: "process", x: 0, y: 0, width: 140, height: 56, text: "投料" },
    { id: "b", shape: "decision", x: 240, y: 0, width: 160, height: 88, text: "是否合格" },
  ],
  edges: [{ id: "e", from: { nodeId: "a", side: "right" }, to: { nodeId: "b", side: "left" }, label: "送检" }],
});
const mindmap = { root: { id: "root", text: '说明文字里的 "flowchart" 不算', children: [] } };

describe("flowcharts in the Android device-only mode", () => {
  let db: NativeDatabase;
  let restore: () => void;

  beforeEach(async () => {
    Reflect.deleteProperty(globalThis, "__nowenNoteNativeDatabaseState");
    Object.assign(window, { Capacitor: { platform: "android" } });
    localStorage.setItem("nowen-mobile-force-local-mode", "1");
    fixture.raw = new SQLiteDatabase(":memory:");
    db = await openNativeDatabase("mobile-local-flowcharts-test");
    const repository = { listNotebooksForWorkspace: async () => [], listNotesForWorkspace: async () => [] };
    restore = installMobileLocalFirstBridge(repository as unknown as NativeLocalRepository, db, "android-local-user");
  });

  afterEach(async () => {
    restore();
    await db.close();
    fixture.raw.close();
    localStorage.clear();
    delete (window as Window & { Capacitor?: unknown }).Capacitor;
    vi.restoreAllMocks();
  });

  it("creates, saves and reopens a flowchart without losing anything", async () => {
    const created = await api.createMindMap({ title: "工艺流程", data: JSON.stringify(flowchart) });
    const edited = { ...flowchart, flow: { ...flowchart.flow, nodes: flowchart.flow!.nodes.map((node) => ({ ...node, x: node.x + 10 })) } };
    await api.updateMindMap(created.id, { data: JSON.stringify(edited) });
    expect(JSON.parse((await api.getMindMap(created.id)).data)).toEqual(edited);
  });

  it("rejects a save based on an outdated version, and never stores the version field", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-12-12T10:00:00Z");
    const created = await api.createMindMap({ title: "工艺流程", data: JSON.stringify(flowchart) });
    vi.setSystemTime("2026-12-12T10:00:05Z");
    const first = JSON.stringify({ ...flowchart, flow: { ...flowchart.flow, edges: [] } });
    const saved = await api.updateMindMap(created.id, { data: first, expectedUpdatedAt: created.updatedAt });
    expect(saved).not.toHaveProperty("expectedUpdatedAt");
    expect(saved.updatedAt).not.toBe(created.updatedAt);

    // 还拿着旧版本号的一次保存：和服务端一样拒绝，已存的内容不动。
    await expect(api.updateMindMap(created.id, { data: JSON.stringify(flowchart), expectedUpdatedAt: created.updatedAt }))
      .rejects.toMatchObject({ status: 409, code: "MINDMAP_CONFLICT" });
    expect((await api.getMindMap(created.id)).data).toBe(first);
    await api.updateMindMap(created.id, { data: JSON.stringify(flowchart), expectedUpdatedAt: saved.updatedAt });
    expect(JSON.parse((await api.getMindMap(created.id)).data)).toEqual(flowchart);
    vi.useRealTimers();
  });

  it("tells flowcharts and mind maps apart in the list", async () => {
    const flow = await api.createMindMap({ title: "流程图", data: JSON.stringify(flowchart) });
    const spaced = await api.createMindMap({ title: "带空格的流程图", data: JSON.stringify(flowchart, null, 2) });
    const plain = await api.createMindMap({ title: "脑图", data: JSON.stringify(mindmap) });
    const broken = await api.createMindMap({ title: "坏数据", data: '{"kind":"flowchart"' });
    const kinds = () => api.getMindMaps().then((maps) => Object.fromEntries(maps.map((map) => [map.id, map.kind ?? null])));
    const expected = { [flow.id]: "flowchart", [spaced.id]: "flowchart", [plain.id]: null, [broken.id]: null };
    expect(await kinds()).toEqual(expected);
    // 列表不应该把整张图的内容带出来。
    expect(JSON.stringify(await api.getMindMaps())).not.toContain("送检");

    // 登录账号但断网时走另一条查询。
    localStorage.removeItem("nowen-mobile-force-local-mode");
    localStorage.setItem("nowen-token", "account-token");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    expect(await kinds()).toEqual(expected);
  });

  it("marks only real templates in the list", async () => {
    const create = (data: unknown) => api.createMindMap({ title: "图", data: typeof data === "string" ? data : JSON.stringify(data) });
    const tree = await create({ ...mindmap, isTemplate: true });
    const flow = await create({ ...flowchart, isTemplate: true });
    for (const data of [
      mindmap,
      flowchart,
      { ...mindmap, isTemplate: false },
      { root: { ...mindmap.root, isTemplate: true } },
      '{"isTemplate":true',
    ]) await create(data);
    const templates = () => api.getMindMaps().then((maps) => maps.filter((map) => map.isTemplate).map((map) => [map.id, map.kind ?? null]).sort());
    const expected = [[tree.id, null], [flow.id, "flowchart"]].sort();
    expect(await templates()).toEqual(expected);
    expect(JSON.stringify(await api.getMindMaps())).not.toContain("送检");

    localStorage.removeItem("nowen-mobile-force-local-mode");
    localStorage.setItem("nowen-token", "account-token");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    expect(await templates()).toEqual(expected);
  });

  it("saves, uses and deletes a template without a network", async () => {
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("没有网络"));
    const createDiagram = async (title: string, data: unknown) => {
      const { resourceId } = await knowledgeTreeApi.create({ parentId: null, nodeType: "mindmap", title });
      await api.updateMindMap(resourceId, { data: JSON.stringify(data) });
      return resourceId;
    };
    const read = async (id: string) => JSON.parse((await api.getMindMap(id)).data);
    const source = await createDiagram("工艺流程", flowchart);
    const template = await createDiagram("模板 · 工艺流程", toSavedTemplateData(await read(source)));
    expect((await api.getMindMaps()).filter((map) => map.isTemplate).map((map) => map.id)).toEqual([template]);

    const copy = await createDiagram("工艺流程", createDataFromSavedTemplate(await read(template)));
    await api.updateMindMap(copy, { data: JSON.stringify({ ...await read(copy), flow: { version: 1, nodes: [], edges: [] } }) });
    expect(await read(template)).toEqual({ ...flowchart, isTemplate: true });
    expect(await read(source)).toEqual(flowchart);

    await api.deleteMindMap(template);
    expect((await api.getMindMaps()).map((map) => map.id).sort()).toEqual([source, copy].sort());
    const { nodes } = await knowledgeTreeApi.list(true);
    expect(nodes.find((node) => node.resourceId === template)?.isDeleted).toBeTruthy();
    expect(network).not.toHaveBeenCalled();
  });
});
