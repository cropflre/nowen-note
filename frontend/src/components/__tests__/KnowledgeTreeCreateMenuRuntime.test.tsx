import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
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
  default: function MockKnowledgeTreePanel({ createRequest }: { createRequest?: KnowledgeTreeInlineCreateRequest }) {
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

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    vi.clearAllMocks();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("updates the open menu and trigger descriptions when switching languages", async () => {
    await act(async () => root.render(<KnowledgeTreePanel />));
    const node = host.querySelector<HTMLButtonElement>('[data-nowen-create-scope="node"]')!;
    const trigger = host.querySelector<HTMLButtonElement>('[data-nowen-create-scope="root"]')!;
    await act(async () => trigger.click());
    for (const [language, create, folder] of [
      ["ja", "新規作成", "フォルダー"],
      ["ko", "새로 만들기", "폴더"],
      ["zh-TW", "新增", "資料夾"],
    ]) {
      await act(async () => { await i18n.changeLanguage(language); });
      expect(trigger.title).toBe(create);
      expect(node.getAttribute("aria-label")).toContain("English Parent Note");
      expect(trigger.getAttribute("aria-label")).toBe(document.querySelector('[role="menu"]')?.getAttribute("aria-label"));
      expect(document.querySelector('[role="menu"]')?.textContent).toContain(folder);
    }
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
      .find((item) => item.textContent === "Rich text document");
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
      .find((item) => item.textContent === "Folder");
    expect(folderItem).toBeDefined();

    await act(async () => folderItem!.click());

    expect(mock.onCreateRequest).toHaveBeenCalledWith(expect.objectContaining({
      parentId: null,
      kind: "folder",
    }));
  });
});
