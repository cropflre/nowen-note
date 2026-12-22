// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { mindMapsApi } from "@/lib/api/mindMaps";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("mindMapsApi.updateMindMap", () => {
  it("restores patch.data when the server omits data after folder re-lock", async () => {
    const patchData = JSON.stringify({ root: { id: "root", text: "编辑后的主题", children: [] } });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      id: "map-1",
      userId: "user-1",
      workspaceId: null,
      title: "机密脑图",
      updatedAt: "2026-12-22 10:00:00.000",
      createdAt: "2026-12-22 09:00:00.000",
      canEdit: true,
    })));

    const saved = await mindMapsApi.updateMindMap("map-1", { data: patchData });
    expect(saved.data).toBe(patchData);
  });

  it("keeps server-returned data when present", async () => {
    const serverData = JSON.stringify({ root: { id: "root", text: "服务端内容", children: [] } });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      id: "map-1",
      userId: "user-1",
      workspaceId: null,
      title: "普通脑图",
      data: serverData,
      updatedAt: "2026-12-22 10:00:00.000",
      createdAt: "2026-12-22 09:00:00.000",
      canEdit: true,
    })));

    const saved = await mindMapsApi.updateMindMap("map-1", { data: '{"root":{"id":"root","text":"本地"}}' });
    expect(saved.data).toBe(serverData);
  });
});
