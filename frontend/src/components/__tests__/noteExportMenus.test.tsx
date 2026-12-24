// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import KnowledgeTreeNodeMenu, { type KnowledgeTreeNodeMenuProps } from "../KnowledgeTreeNodeMenu";
import { useNoteContextActions } from "../noteList/useNoteContextActions";

const mocks = vi.hoisted(() => ({
  exportPdf: vi.fn(), exportMarkdown: vi.fn(), exportImage: vi.fn(),
  getNote: vi.fn(async () => ({ id: "n1", title: "测试", content: "", contentText: "" })),
  toast: { error: vi.fn(), info: vi.fn(() => "progress"), warning: vi.fn(), success: vi.fn(), dismiss: vi.fn() },
}));
vi.mock("@/lib/exportServiceLazy", () => ({
  exportNotebook: vi.fn(), exportSingleNote: mocks.exportMarkdown, exportSingleNoteAsHtml: vi.fn(), exportNoteAsImage: mocks.exportImage,
  exportSingleNoteAsPDF: mocks.exportPdf,
}));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  actual.api.getNote = mocks.getNote as unknown as typeof actual.api.getNote;
  return actual;
});
vi.mock("@/hooks/useCapacitor", () => ({ haptic: { light: vi.fn() } }));
vi.mock("@/store/AppContext", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/store/AppContext")>(),
  useApp: () => ({ state: { notebooks: [], activeNote: null, selectedNotebookId: null } }),
  useAppActions: () => ({ refreshNotes: vi.fn(), refreshNotebooks: vi.fn() }),
}));
vi.mock("@/components/ContextMenu", () => ({
  default: ({ onAction }: { onAction: (id: string) => void }) => <>
    <button id="tree-pdf" onClick={() => onAction("export_note_pdf")} />
    <button id="tree-md" onClick={() => onAction("export_note_md")} />
    <button id="tree-png" onClick={() => onAction("export_note_png")} />
  </>,
}));

const treeNode = {
  id: "note:n1", resourceType: "note", resourceId: "n1", nodeType: "note", title: "测试", childCount: 0,
  access: { capabilities: {} },
} as unknown as KnowledgeTreeNodeMenuProps["node"];
let listMenu: ReturnType<typeof useNoteContextActions>;
function ListMenu() {
  listMenu = useNoteContextActions({
    actions: {}, state: { notebooks: [], notes: [{ id: "n1", title: "测试", notebookId: "b" }], viewMode: "all", activeNote: null },
    t: (key: string) => key, setSelectedIds: vi.fn(), setLastClickedId: vi.fn(), fetchNotes: vi.fn(), menu: { targetId: "n1" }, closeMenu: vi.fn(),
  } as unknown as Parameters<typeof useNoteContextActions>[0]);
  return null;
}

let root: Root;
let host: HTMLElement;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<>
    <ListMenu />
    <KnowledgeTreeNodeMenu
      menu={{ isOpen: true, x: 0, y: 0, targetId: "note:n1", targetType: "note" } as KnowledgeTreeNodeMenuProps["menu"]}
      menuRef={createRef()} node={treeNode} nodes={[]} isNodeUnlocked={() => true} onUnlockNode={vi.fn()}
      onClose={vi.fn()} onOpen={vi.fn()} onSplit={vi.fn()} onCreate={vi.fn()} onRename={vi.fn()} onMove={vi.fn()}
      onPermissions={vi.fn()} onPassword={vi.fn()} onDelete={vi.fn()} onReload={vi.fn()} onNotePatched={vi.fn()}
    />
  </>));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const fromTree = () => act(async () => { host.querySelector<HTMLElement>("#tree-pdf")!.click(); });
const fromList = () => act(async () => { await listMenu.handleMenuAction("export_pdf"); });

describe("导出 PDF 后的提示", () => {
  for (const [name, run] of [["目录菜单", fromTree], ["笔记列表菜单", fromList]] as const) {
    it(`${name}：取消保存时不说导出成功`, async () => {
      mocks.exportPdf.mockResolvedValue({ ok: false, mode: "canceled" });
      await run();
      expect(mocks.exportPdf).toHaveBeenCalledWith("n1");
      expect(mocks.toast.dismiss).toHaveBeenCalledWith("progress");
      expect(mocks.toast.success).not.toHaveBeenCalled();
      expect(mocks.toast.error).not.toHaveBeenCalled();
    });

    it(`${name}：存到手机后提示成功`, async () => {
      mocks.exportPdf.mockResolvedValue({ ok: true, mode: "device" });
      await run();
      expect(mocks.toast.success).toHaveBeenCalledTimes(1);
      expect(mocks.toast.error).not.toHaveBeenCalled();
    });
  }
});

describe("导出 Markdown 后的提示", () => {
  const entries = [
    ["目录菜单", () => act(async () => { host.querySelector<HTMLElement>("#tree-md")!.click(); })],
    ["笔记列表菜单", () => act(async () => { await listMenu.handleMenuAction("export_md"); })],
  ] as const;
  for (const [name, run] of entries) {
    it(`${name}：取消保存时既不说成功也不说失败`, async () => {
      mocks.exportMarkdown.mockResolvedValue("canceled");
      await run();
      expect(mocks.exportMarkdown).toHaveBeenCalledTimes(1);
      expect(mocks.toast.dismiss).toHaveBeenCalledWith("progress");
      expect(mocks.toast.success).not.toHaveBeenCalled();
      expect(mocks.toast.error).not.toHaveBeenCalled();
    });

    it(`${name}：没存进手机时显示原因`, async () => {
      mocks.exportMarkdown.mockRejectedValue(new Error("手机存储空间不足"));
      await run();
      expect(mocks.toast.success).not.toHaveBeenCalled();
      expect(mocks.toast.error).toHaveBeenCalledWith("手机存储空间不足");
    });
  }
});

describe("导出图片时的提示", () => {
  const entries = [
    ["目录菜单", () => act(async () => { host.querySelector<HTMLElement>("#tree-png")!.click(); })],
    ["笔记列表菜单", () => act(async () => { await listMenu.handleMenuAction("export_png"); })],
  ] as const;
  for (const [name, run] of entries) {
    it(`${name}：打开导出面板就收起提示，结果由面板自己说明，直接关掉面板不说导出失败`, async () => {
      mocks.exportImage.mockResolvedValue(undefined);
      await run();
      expect(mocks.exportImage).toHaveBeenCalledWith(expect.objectContaining({ id: "n1" }), { format: "png" });
      expect(mocks.toast.dismiss).toHaveBeenCalledWith("progress");
      expect(mocks.toast.success).not.toHaveBeenCalled();
      expect(mocks.toast.error).not.toHaveBeenCalled();
    });
  }
});
