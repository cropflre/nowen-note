import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import KnowledgeTreePanel from "../KnowledgeTreeCreateMenuRuntime";
import type { KnowledgeTreeInlineCreateRequest } from "../KnowledgeTreePanel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mock = vi.hoisted(() => ({
  onCreateRequest: vi.fn(),
  actions: { refreshNotebooks: vi.fn(), refreshNotes: vi.fn() },
  state: { noteListCollapsed: false },
}));

vi.mock("@/store/AppContext", () => ({
  useApp: () => ({ state: mock.state }),
  useAppActions: () => mock.actions,
}));
vi.mock("@/lib/knowledgeTreeDuplicateAsChild", () => ({
  resolveDuplicableKnowledgeTreeNote: async () => null,
  duplicateKnowledgeTreeNoteAsChild: vi.fn(),
}));
vi.mock("@/lib/excelApi", () => ({
  isExcelCreationEnabled: async () => false,
}));
vi.mock("@/components/NoteTemplatePickerDialog", () => ({ default: () => null }));
vi.mock("../EncryptedNoteCreateDialog", () => ({ default: () => null }));
vi.mock("../KnowledgeTreePanel", () => ({
  FOCUS_KNOWLEDGE_TREE_EVENT: "nowen:focus-knowledge-tree",
  KNOWLEDGE_TREE_CHANGED_EVENT: "nowen:knowledge-tree-changed",
  default: ({ createRequest }: { createRequest?: KnowledgeTreeInlineCreateRequest }) => {
    React.useEffect(() => {
      if (createRequest) mock.onCreateRequest(createRequest);
    }, [createRequest]);
    return (
      <div>
        <button type="button" title="New root folder" data-knowledge-tree-create-trigger="root">
          +
        </button>
        <div data-knowledge-tree-node-id="note:en-parent">
          <button type="button" title="English Parent Note">English Parent Note</button>
          <button type="button" title="New document" data-knowledge-tree-create-trigger="node">
            +
          </button>
        </div>
      </div>
    );
  },
}));

describe("KnowledgeTreeCreateMenuRuntime non-Chinese locale support", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.clearAllMocks();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("opens the create dropdown for a note row plus button even when button title is English", async () => {
    await act(async () => root.render(<KnowledgeTreePanel />));

    const nodePlus = host.querySelector<HTMLButtonElement>('button[data-knowledge-tree-create-trigger="node"]')!;
    expect(nodePlus.getAttribute("data-nowen-create-scope")).toBe("node");
    expect(nodePlus.getAttribute("aria-haspopup")).toBe("menu");

    await act(async () => nodePlus.click());

    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).not.toBeNull();
    const richTextItem = Array.from(menu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((item) => item.textContent === "富文本文档");
    expect(richTextItem).toBeDefined();

    await act(async () => richTextItem!.click());

    expect(mock.onCreateRequest).toHaveBeenCalledWith(expect.objectContaining({
      parentId: "note:en-parent",
      kind: "note",
    }));
  });

  it("opens the root create dropdown when root button title is English", async () => {
    await act(async () => root.render(<KnowledgeTreePanel />));

    const rootPlus = host.querySelector<HTMLButtonElement>('button[data-knowledge-tree-create-trigger="root"]')!;
    expect(rootPlus.getAttribute("data-nowen-create-scope")).toBe("root");

    await act(async () => rootPlus.click());

    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).not.toBeNull();
    const folderItem = Array.from(menu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((item) => item.textContent === "文件夹");
    expect(folderItem).toBeDefined();

    await act(async () => folderItem!.click());

    expect(mock.onCreateRequest).toHaveBeenCalledWith(expect.objectContaining({
      parentId: null,
      kind: "folder",
    }));
  });
});
