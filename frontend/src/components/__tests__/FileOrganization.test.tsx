import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import FileMoveDialog from "../FileMoveDialog";
import AttachmentDetailDrawer from "../attachmentDetail/AttachmentDetailDrawer";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({ list: vi.fn(), move: vi.fn(), get: vi.fn(), access: vi.fn(), copied: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/api", () => ({
  api: { attachmentFolders: { list: mocks.list }, files: { move: mocks.move, get: mocks.get, setExternalAccess: mocks.access } },
  getCurrentWorkspace: () => "personal",
  getBaseUrl: () => "https://notes.test/api",
  resolveAttachmentUrl: (url: string) => `http://localhost${url}`,
}));
vi.mock("@/hooks/useSiteSettings", () => ({ useSiteSettings: () => ({ siteConfig: {} }) }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), info: vi.fn(), error: mocks.error } }));
vi.mock("@/lib/clipboard", () => ({ copyText: mocks.copied }));
vi.mock("@/components/attachmentPreview/AttachmentPreview", () => ({ default: () => <div>Preview</div> }));
vi.mock("@/components/fileExplorer/AssetTagEditor", () => ({ default: () => null }));
vi.mock("@/components/fileExplorer/AssetDescription", () => ({ default: () => null }));
vi.mock("@/components/ui/scroll-area", () => ({ ScrollArea: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
const detail = { id: "file-1", filename: "中文文件.pdf", mimeType: "application/pdf", size: 5, createdAt: "2026-10-14T00:00:00Z",
  category: "file", url: "/api/attachments/file-1", folderId: "a", folderName: "目录甲", references: [], primaryNote: null,
  canManage: true, externalAccessEnabled: true };
const translate = (key: string) => key;
// Keep useTranslation's function identity stable, as it is in the app.
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: translate }) }));

describe("file organization controls", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue({ folders: [{ id: "a", name: "目录甲" }, { id: "b", name: "目录乙" }] });
    mocks.move.mockResolvedValue({ moved: 1, folderId: "b", folderName: "目录乙" });
    mocks.get.mockResolvedValue(detail);
    mocks.access.mockResolvedValue({ externalAccessEnabled: false });
    vi.stubGlobal("matchMedia", vi.fn((media: string): MediaQueryList => ({
      matches: false, media, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(),
      addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
    })));
    container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
  async function click(label: string) {
    const button = [...container.querySelectorAll("button")].find((b) => b.textContent === label);
    expect(button).toBeTruthy();
    await act(async () => { button!.click(); });
  }

  it("moves selected files to a chosen folder only after the API succeeds", async () => {
    const onMoved = vi.fn(); const onClose = vi.fn();
    await act(async () => { root.render(<FileMoveDialog ids={["file-1"]} currentFolderId="a" onMoved={onMoved} onClose={onClose} />); });
    await click("目录乙");
    await click("fileManager.moveFiles");
    expect(mocks.move).toHaveBeenCalledWith(["file-1"], "b", { "file-1": "a" });
    expect(onMoved).toHaveBeenCalledWith("b", "目录乙"); expect(onClose).toHaveBeenCalledOnce();
  });

  it("retains the dialog and selection when moving fails", async () => {
    mocks.move.mockRejectedValue(new Error("No access")); const onMoved = vi.fn(); const onClose = vi.fn();
    await act(async () => { root.render(<FileMoveDialog ids={["file-1"]} onMoved={onMoved} onClose={onClose} />); });
    await click("fileManager.moveFiles");
    expect(mocks.error).toHaveBeenCalledWith("No access"); expect(onMoved).not.toHaveBeenCalled(); expect(onClose).not.toHaveBeenCalled();
  });

  it("does not allow a move when folder loading fails", async () => {
    mocks.list.mockRejectedValue(new Error("Offline"));
    await act(async () => { root.render(<FileMoveDialog ids={["file-1"]} onMoved={vi.fn()} onClose={vi.fn()} />); });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Offline");
    await click("fileManager.moveFiles"); expect(mocks.move).not.toHaveBeenCalled();
  });

  it("turns off external access without removing the preview or owner download", async () => {
    await act(async () => { root.render(<AttachmentDetailDrawer attachmentId="file-1" onClose={vi.fn()} />); });
    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    await act(async () => { checkbox.click(); });
    expect(mocks.access).toHaveBeenCalledWith("file-1", false);
    expect(checkbox.checked).toBe(false);
    expect(container.textContent).toContain("fileManager.externalDisabled");
    expect(container.textContent).toContain("Preview");
    expect(container.textContent).toContain("attachmentDetail.downloadFile");
    expect(container.textContent).not.toContain("attachmentDetail.openWith");
    expect(container.textContent).not.toContain("attachmentDetail.copyFormat");
  });

  it("uses a fresh signed attachment for Open With and treats cancellation silently", async () => {
    const openWithApp = vi.fn().mockResolvedValue({ ok: false, error: "CANCELLED" });
    vi.stubGlobal("nowenDesktop", { isDesktop: true, attachments: { openWithApp } });
    await act(async () => { root.render(<AttachmentDetailDrawer attachmentId={detail.id} onClose={vi.fn()} />); });
    mocks.get.mockResolvedValueOnce({ ...detail, accessUrls: { [detail.id]: detail.url + "?sig=test&exp=123&scope=user" } });
    await click("attachmentDetail.openWith");
    expect(openWithApp).toHaveBeenCalledWith({
      apiBase: "https://notes.test/api", kind: "attachments", attachmentId: detail.id,
      signature: { sig: "test", exp: "123", scope: "user" },
    });
    expect(mocks.error).not.toHaveBeenCalled();
    await click("attachmentDetail.openWith");
    expect(openWithApp).toHaveBeenCalledTimes(1);
    expect(mocks.error).toHaveBeenCalledWith("attachmentDetail.openWithFailed");
  });

  it("DCC-006: discards a delayed Open With signature after switching servers", async () => {
    const openWithApp = vi.fn();
    vi.stubGlobal("nowenDesktop", { isDesktop: true, attachments: { openWithApp } });
    await act(async () => { root.render(<AttachmentDetailDrawer attachmentId={detail.id} onClose={vi.fn()} />); });
    mocks.get.mockImplementationOnce(async () => {
      localStorage.setItem("nowen-server-url", "https://another.test");
      return { ...detail, accessUrls: { [detail.id]: detail.url + "?sig=test&exp=123&scope=user" } };
    });
    try {
      await click("attachmentDetail.openWith");
      expect(openWithApp).not.toHaveBeenCalled();
      expect(mocks.error).not.toHaveBeenCalled();
    } finally {
      localStorage.removeItem("nowen-server-url");
    }
  });

  it("retains the last confirmed access state on API failure", async () => {
    mocks.access.mockRejectedValue(new Error("Offline"));
    await act(async () => { root.render(<AttachmentDetailDrawer attachmentId="file-1" onClose={vi.fn()} />); });
    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await act(async () => { checkbox.click(); });
    expect(checkbox.checked).toBe(true); expect(mocks.error).toHaveBeenCalledWith("Offline");
  });

  it("hides management controls for read-only files", async () => {
    mocks.get.mockResolvedValue({ ...detail, canManage: false });
    await act(async () => { root.render(<AttachmentDetailDrawer attachmentId="file-1" onClose={vi.fn()} />); });
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(container.textContent).not.toContain("fileManager.moveFiles");
  });

  it("ignores an old file's privacy response after switching to another file", async () => {
    let complete!: (value: { externalAccessEnabled: boolean }) => void;
    mocks.access.mockImplementation(() => new Promise((resolve) => { complete = resolve; }));
    const onClose = vi.fn();
    await act(async () => { root.render(<AttachmentDetailDrawer attachmentId="file-1" onClose={onClose} />); });
    await act(async () => { (container.querySelector('input[type="checkbox"]') as HTMLInputElement).click(); });
    mocks.get.mockResolvedValue({ ...detail, id: "file-2" });
    await act(async () => { root.render(<AttachmentDetailDrawer attachmentId="file-2" onClose={onClose} />); });
    await act(async () => { complete({ externalAccessEnabled: false }); });
    expect((container.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(true);
  });

  it("renders referencing mind maps and flowcharts and jumps to active diagrams", async () => {
    const onJumpToDiagram = vi.fn();
    const onClose = vi.fn();
    mocks.get.mockResolvedValue({
      ...detail,
      references: [],
      diagramReferences: [
        { id: "map-1", title: "架构导图", kind: "mindmap", isTrashed: 0, updatedAt: "2026-12-20T00:00:00Z" },
        { id: "flow-1", title: "审批流程", kind: "flowchart", isTrashed: 1, updatedAt: "2026-12-20T00:00:00Z" },
      ],
    });
    await act(async () => {
      root.render(<AttachmentDetailDrawer attachmentId="file-1" onClose={onClose} onJumpToDiagram={onJumpToDiagram} />);
    });
    expect(container.textContent).toContain("attachmentDetail.referencedDiagrams");
    expect(container.textContent).toContain("架构导图");
    expect(container.textContent).toContain("attachmentDetail.diagramKindMindmap");
    expect(container.textContent).toContain("审批流程");
    expect(container.textContent).toContain("attachmentDetail.diagramKindFlowchart");
    expect(container.textContent).not.toContain("attachmentDetail.noReferences");

    const mapButton = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("架构导图"));
    const trashedFlowButton = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("审批流程"));
    expect(mapButton).toBeTruthy();
    expect(trashedFlowButton).toBeUndefined();
    await act(async () => { mapButton!.click(); });
    expect(onJumpToDiagram).toHaveBeenCalledWith("map-1");
    expect(onClose).toHaveBeenCalledOnce();
  });
});
