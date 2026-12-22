import { describe, expect, it } from "vitest";
import { buildMindMapOverviewItems, getMindMapCreationLocations } from "@/lib/mindMapOverview";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import type { MindMapListItem } from "@/types";

const access = { capabilities: { canCreate: true } } as KnowledgeTreeNode["access"];
const folder = { id: "notebook:project", parentId: null, nodeType: "folder", resourceType: "notebook", title: "项目", access } as KnowledgeTreeNode;
const nested = { ...folder, id: "notebook:design", parentId: folder.id, title: "设计" } as KnowledgeTreeNode;
const mapNode = { id: "mindmap:map-a", parentId: nested.id, resourceType: "mindmap", resourceId: "map-a" } as KnowledgeTreeNode;
const maps = [
  { id: "map-a", title: "结构图", updatedAt: "2026-09-27T10:00:00Z", starred: 1 },
  { id: "map-b", title: "草稿", updatedAt: "2026-09-26T10:00:00Z", starred: 0, folderId: "legacy-folder" },
] as MindMapListItem[];

describe("mind map overview", () => {
  it("uses the unified tree for paths, never the legacy folderId", () => {
    const rows = buildMindMapOverviewItems(maps, [folder, nested, mapNode], [], "", "all");
    expect(rows.map((row) => row.path)).toEqual(["项目 / 设计", "当前空间"]);
    expect(buildMindMapOverviewItems(maps, [folder, nested, mapNode], [], "设计", "all")
      .map((row) => row.map.id)).toEqual(["map-a"]);
  });

  it("filters favorites and sorts recently opened maps from shared tree history", () => {
    const recent = [{ nodeId: "mindmap:map-b", openedAt: 20 }, { nodeId: mapNode.id, openedAt: 10 }];
    expect(buildMindMapOverviewItems(maps, [folder, nested, mapNode], recent, "", "recent")
      .map((row) => row.map.id)).toEqual(["map-b", "map-a"]);
    expect(buildMindMapOverviewItems(maps, [folder, nested, mapNode], recent, "", "starred")
      .map((row) => row.map.id)).toEqual(["map-a"]);
  });

  it("offers only writable unified-tree directories as creation locations", () => {
    const readonly = { ...nested, id: "notebook:readonly", access: { capabilities: { canCreate: false } } } as KnowledgeTreeNode;
    expect(getMindMapCreationLocations([folder, nested, readonly])).toEqual([
      { id: folder.id, path: "当前空间 / 项目" },
      { id: nested.id, path: "当前空间 / 项目 / 设计" },
    ]);
  });

  it("hides locked password-protected folders and their descendants from creation locations and overview items", () => {
    const secretFolder = {
      ...folder,
      id: "notebook:secret",
      title: "机密",
      isPasswordProtected: 1,
    } as KnowledgeTreeNode;
    const secretChild = {
      ...nested,
      id: "notebook:secret-child",
      parentId: secretFolder.id,
      title: "子目录",
      isPasswordProtected: 0,
    } as KnowledgeTreeNode;
    const secretMapNode = {
      id: "mindmap:map-secret",
      parentId: secretChild.id,
      resourceType: "mindmap",
      resourceId: "map-secret",
    } as KnowledgeTreeNode;
    const allNodes = [folder, secretFolder, secretChild, mapNode, secretMapNode];
    const allMaps = [
      ...maps,
      { id: "map-secret", title: "机密图", updatedAt: "2026-09-28T10:00:00Z", starred: 0 } as MindMapListItem,
    ];
    const recent = [
      { nodeId: secretMapNode.id, openedAt: 30 },
      { nodeId: "mindmap:map-b", openedAt: 20 },
    ];

    expect(getMindMapCreationLocations(allNodes, new Set())).toEqual([
      { id: folder.id, path: "当前空间 / 项目" },
    ]);
    expect(getMindMapCreationLocations(allNodes, new Set([secretFolder.id]))).toEqual([
      { id: secretFolder.id, path: "当前空间 / 机密" },
      { id: secretChild.id, path: "当前空间 / 机密 / 子目录" },
      { id: folder.id, path: "当前空间 / 项目" },
    ]);

    expect(buildMindMapOverviewItems(allMaps, allNodes, recent, "", "recent", new Set()).map((r) => r.map.id))
      .toEqual(["map-b"]);
    expect(buildMindMapOverviewItems(allMaps, allNodes, recent, "", "all", new Set()).map((r) => r.map.id))
      .toEqual(["map-a", "map-b"]);
    expect(buildMindMapOverviewItems(allMaps, allNodes, recent, "", "recent", new Set([secretFolder.id])).map((r) => r.map.id))
      .toEqual(["map-secret", "map-b"]);
  });
});
