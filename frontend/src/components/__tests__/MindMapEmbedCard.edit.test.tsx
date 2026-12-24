// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const MAP_ID = "11111111-1111-4111-8111-111111111111";
const { loadDocumentMindMap, invalidateDocumentMindMapCache } = vi.hoisted(() => ({
  loadDocumentMindMap: vi.fn(),
  invalidateDocumentMindMapCache: vi.fn(async () => {}),
}));

vi.mock("@/lib/documentMindMapRuntime", () => ({
  DOCUMENT_MINDMAP_CHANGED_EVENT: "nowen:mindmap-changed",
  invalidateDocumentMindMapCache,
  loadDocumentMindMap,
}));

vi.mock("@/components/MindMapEditor", () => ({
  default: (props: { embeddedMindMapId?: string; embeddedMode?: boolean }) => (
    <div
      data-testid="embedded-native-mindmap-editor"
      data-map-id={props.embeddedMindMapId}
      data-embedded={String(Boolean(props.embeddedMode))}
    >
      native editor
    </div>
  ),
}));

import i18n from "@/i18n";
import MindMapEmbedCard from "@/components/MindMapEmbedCard";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

function map(canEdit: boolean) {
  return {
    id: MAP_ID,
    userId: "owner",
    workspaceId: null,
    title: "产品脑图",
    data: JSON.stringify({
      root: {
        id: "root",
        text: "产品",
        children: [{ id: "child", text: "文档内编辑", children: [] }],
      },
    }),
    createdAt: "2026-09-24 10:00:00",
    updatedAt: "2026-09-24 10:00:00",
    canEdit,
  };
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("MindMapEmbedCard embedded editor", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    loadDocumentMindMap.mockReset();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    document.body.innerHTML = "";
  });

  it("localizes the existing preview controls in all five languages without reloading the document", async () => {
    loadDocumentMindMap.mockResolvedValue({ map: map(true), source: "cache", cachedAt: Date.now() });
    await act(async () => root.render(<MindMapEmbedCard href={`mindmap:${MAP_ID}`} />));
    await flushEffects();
    const before = loadDocumentMindMap.mock.calls.length;
    for (const [locale, label] of [["zh-CN", "文档内编辑"], ["zh-TW", "文件內編輯"], ["en", "Edit in document"], ["ja", "文書内で編集"], ["ko", "문서 내 편집"]]) {
      await act(async () => { await i18n.changeLanguage(locale); });
      expect(Array.from(host.querySelectorAll("button")).some((button) => button.textContent?.includes(label))).toBe(true);
      expect(host.textContent).toContain("产品脑图");
      expect(host.textContent).toContain("文档内编辑"); // source node, not the localized UI
    }
    expect(loadDocumentMindMap).toHaveBeenCalledTimes(before);
  });

  it("offers the native in-document editor only when the source map is editable", async () => {
    loadDocumentMindMap.mockResolvedValue({
      map: map(true),
      source: "network",
    });

    await act(async () => {
      root.render(<MindMapEmbedCard href={`mindmap:${MAP_ID}`} />);
    });
    await flushEffects();

    const editButton = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("文档内编辑"),
    ) as HTMLButtonElement | undefined;
    expect(editButton).toBeTruthy();

    await act(async () => {
      editButton?.click();
      await Promise.resolve();
    });
    await flushEffects();

    const dialog = document.querySelector('[data-document-mindmap-editor-dialog="true"]');
    expect(dialog).not.toBeNull();
    const editor = document.querySelector('[data-testid="embedded-native-mindmap-editor"]');
    expect(editor?.getAttribute("data-map-id")).toBe(MAP_ID);
    expect(editor?.getAttribute("data-embedded")).toBe("true");
  });

  it("keeps read-only collaborators in preview mode", async () => {
    loadDocumentMindMap.mockResolvedValue({
      map: map(false),
      source: "network",
    });

    await act(async () => {
      root.render(<MindMapEmbedCard href={`mindmap:${MAP_ID}`} />);
    });
    await flushEffects();

    expect(
      Array.from(host.querySelectorAll("button")).some(
        (button) => button.textContent?.includes("文档内编辑"),
      ),
    ).toBe(false);
    expect(host.textContent).toContain("打开编辑器");
  });

  it("closes embedded editing, hides preview with unlock hint, and refreshes on password session changes", async () => {
    loadDocumentMindMap.mockResolvedValueOnce({
      map: map(true),
      source: "network",
    });

    await act(async () => {
      root.render(<MindMapEmbedCard href={`mindmap:${MAP_ID}`} />);
    });
    await flushEffects();

    const editButton = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("文档内编辑"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      editButton?.click();
      await Promise.resolve();
    });
    await flushEffects();
    expect(document.querySelector('[data-document-mindmap-editor-dialog="true"]')).not.toBeNull();

    // 目录重新锁定后，服务端返回 404
    const notFound = Object.assign(new Error("思维导图不存在"), { status: 404 });
    loadDocumentMindMap.mockRejectedValueOnce(notFound);
    await act(async () => {
      window.dispatchEvent(new Event("nowen:knowledge-tree-password-session-changed"));
      await Promise.resolve();
    });
    await flushEffects();

    expect(document.querySelector('[data-document-mindmap-editor-dialog="true"]')).toBeNull();
    expect(host.textContent).toContain("所在目录未解锁");

    // 再次解锁后自动恢复
    loadDocumentMindMap.mockResolvedValueOnce({
      map: map(true),
      source: "network",
    });
    await act(async () => {
      window.dispatchEvent(new Event("nowen:knowledge-tree-password-session-changed"));
      await Promise.resolve();
    });
    await flushEffects();
    expect(host.textContent).toContain("产品脑图");
  });

  it("invalidates cache and hides preview when locked while offline", async () => {
    invalidateDocumentMindMapCache.mockClear();
    loadDocumentMindMap.mockResolvedValueOnce({
      map: map(true),
      source: "cache",
      cachedAt: Date.now(),
    });

    await act(async () => {
      root.render(<MindMapEmbedCard href={`mindmap:${MAP_ID}`} />);
    });
    await flushEffects();
    expect(host.textContent).toContain("产品脑图");

    const onLineSpy = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      await act(async () => {
        window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-password-locked", {
          detail: { reason: "manual", folderIds: ["notebook:secret"] },
        }));
        await Promise.resolve();
      });
      await flushEffects();

      expect(invalidateDocumentMindMapCache).toHaveBeenCalledWith(MAP_ID);
      expect(host.textContent).toContain("所在目录未解锁");
    } finally {
      onLineSpy.mockRestore();
    }
  });
});
