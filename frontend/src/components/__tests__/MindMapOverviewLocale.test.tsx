// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import i18n from "@/i18n";
import MindMapOverview from "@/components/MindMapOverview";
import type { MindMapListItem } from "@/types";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("localizes overview controls and generated breadcrumb without altering map names, folder names or action IDs", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const map = { id: "map-a", title: "我的导图", updatedAt: "2026-12-23T00:00:00Z" } as MindMapListItem;
  const folder = { id: "folder-a", title: "真实文件夹", nodeType: "folder", access: { capabilities: { canCreate: true } } } as KnowledgeTreeNode;
  const onOpen = vi.fn();
  try {
    await act(async () => root.render(<MindMapOverview maps={[map]} treeNodes={[folder]} loading={false} onOpen={onOpen} onCreate={vi.fn()} onToggleStar={vi.fn()} onDelete={vi.fn()} onContextMenu={vi.fn()} />));
    for (const [lng, title, rootLabel] of [["zh-CN", "全部脑图", "当前空间"], ["zh-TW", "全部心智圖", "目前空間"], ["en", "All mind maps", "Current workspace"], ["ja", "すべてのマインドマップ", "現在のワークスペース"], ["ko", "모든 마인드맵", "현재 워크스페이스"]]) {
      await act(async () => { await i18n.changeLanguage(lng); });
      expect(host.querySelector("h1")?.textContent).toBe(title);
      expect(host.textContent).toContain("我的导图");
      expect(host.textContent).toContain(rootLabel + " / 真实文件夹");
      expect(host.textContent).toContain(rootLabel);
    }
    const open = Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.includes("我的导图"));
    await act(async () => { open?.click(); });
    expect(onOpen).toHaveBeenCalledWith("map-a");
  } finally {
    await act(async () => root.unmount());
    await i18n.changeLanguage("zh-CN");
    host.remove();
  }
});
