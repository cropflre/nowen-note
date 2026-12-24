// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getMindMap, updateMindMap } = vi.hoisted(() => ({ getMindMap: vi.fn(), updateMindMap: vi.fn() }));

vi.mock("@/lib/api", () => ({ api: { getMindMap, updateMindMap } }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }));

import i18n from "@/i18n";
import MindMapAppearanceBridge from "@/components/MindMapAppearanceBridge";
import { api } from "@/lib/api";
import { MINDMAP_APPEARANCE_EVENT } from "@/lib/mindMapAppearance";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 用同一个模板新建的两张图：标题和中心主题完全一样。
const stored: Record<string, string> = {};
const makeData = (branch: string) => JSON.stringify({ root: { id: "root", text: "周会", children: [{ id: "a", text: branch, children: [] }] } });

function Editor({ id }: { id: string }) {
  return (
    <div data-mindmap-id={id}>
      <div className="border-b"><div><h1>周会</h1></div><div /></div>
      <div className="flex-1 flex overflow-hidden"><div data-mindmap-node-id="root">周会</div></div>
    </div>
  );
}

describe("mind map node style control", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    getMindMap.mockImplementation(async (id: string) => ({ id, title: "周会", data: stored[id] }));
    updateMindMap.mockReset().mockImplementation(async (id: string, payload: { data: string }) => {
      stored[id] = payload.data;
      return { id, title: "周会", data: payload.data };
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 60); }); });
  const open = async (id: string) => {
    await api.getMindMap(id);
    await act(async () => { root.render(<><Editor id={id} /><MindMapAppearanceBridge /></>); });
    await settle();
  };
  const choose = async (label: string) => {
    const button = Array.from(host.querySelectorAll("button")).find((item) => item.textContent === label)!;
    await act(async () => button.click());
    await settle();
  };

  // 控件记住的图是模块级状态，每个用例用自己的 id。
  it("changes the open map, not another one with the same title and topic", async () => {
    stored.first = makeData("第一张");
    stored.second = makeData("第二张");
    await open("first");
    await open("second");
    await choose("简洁");
    expect(updateMindMap).toHaveBeenCalledTimes(1);
    expect(updateMindMap.mock.calls[0][0]).toBe("second");
    const saved = JSON.parse(stored.second);
    expect(saved.appearance).toEqual({ nodeStyle: "minimal" });
    expect(saved.root.children[0].text).toBe("第二张");
    expect(JSON.parse(stored.first).appearance).toBeUndefined();
  });

  it("starts from the latest content after the same map was loaded again", async () => {
    stored.reloaded = makeData("旧内容");
    await open("reloaded");
    stored.reloaded = makeData("另一台设备改过");
    await open("reloaded");
    await choose("简洁");
    expect(updateMindMap).toHaveBeenCalledTimes(1);
    expect(JSON.parse(stored.reloaded).root.children[0].text).toBe("另一台设备改过");
  });

  it("tells the editor which map changed", async () => {
    stored.notified = makeData("分支");
    await open("notified");
    const details: unknown[] = [];
    const listener = (event: Event) => details.push((event as CustomEvent).detail);
    window.addEventListener(MINDMAP_APPEARANCE_EVENT, listener);
    await choose("简洁");
    window.removeEventListener(MINDMAP_APPEARANCE_EVENT, listener);
    expect(details[0]).toEqual({ activeId: "notified", nodeStyle: "minimal" });
  });
});
