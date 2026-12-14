// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";
import type { DiagramAttachment, FileDetail, FileItem } from "@/types";

const mocks = vi.hoisted(() => ({
  upload: vi.fn(), get: vi.fn(), list: vi.fn(), attach: vi.fn(), download: vi.fn(), toastError: vi.fn(),
  t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${Object.values(values).join("|")}` : key,
}));
vi.mock("@/lib/api", () => ({
  api: { mindMapFiles: { upload: mocks.upload, get: mocks.get, list: mocks.list, attach: mocks.attach } },
  resolveAttachmentUrl: (url: string) => `https://server.test${url}`,
}));
vi.mock("@/lib/downloadFile", () => ({ downloadAttachment: mocks.download }));
vi.mock("@/lib/toast", () => ({ toast: { error: mocks.toastError } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock("@/components/attachmentPreview/AttachmentPreview", () => ({
  default: ({ url, filename }: { url: string; filename: string }) => <div data-preview={url}>{filename}</div>,
}));

import NodeAttachments from "@/components/diagram/NodeAttachments";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MAP = { id: "map", workspaceId: "team" };
const contract: DiagramAttachment = { id: "f1", name: "合同.pdf", mimeType: "application/pdf", size: 1536 };
const item = (id: string, filename: string) => ({ id, filename, mimeType: "text/plain", size: 4, url: `/api/attachments/${id}` }) as FileItem;
const detail = (overrides: Partial<FileDetail> = {}) => ({
  ...item("f1", "合同（最终版）.pdf"), references: [], ...overrides,
}) as FileDetail;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });

describe("node attachments panel", () => {
  let host: HTMLDivElement;
  let root: Root;
  let canvasShortcut: ReturnType<typeof vi.fn>;
  const onAdd = vi.fn();
  const onRemove = vi.fn();
  const onClose = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    onAdd.mockReturnValue("added");
    mocks.upload.mockImplementation(async (_map: unknown, file: File) => item(`id-${file.name}`, file.name));
    mocks.get.mockResolvedValue(detail());
    mocks.download.mockResolvedValue(undefined);
    mocks.list.mockResolvedValue({ items: [item("lib", "图纸.txt")], page: 1, pageSize: 50, total: 1 });
    mocks.attach.mockResolvedValue(item("lib-copy", "图纸.txt"));
    canvasShortcut = vi.fn();
    window.addEventListener("keydown", canvasShortcut);
    host = document.createElement("div");
    host.tabIndex = -1;
    document.body.appendChild(host);
    host.focus();
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    window.removeEventListener("keydown", canvasShortcut);
  });

  const render = (props: Partial<React.ComponentProps<typeof NodeAttachments>> = {}) => act(async () => {
    root.render(
      <NodeAttachments
        map={MAP}
        attachments={[contract]}
        anchor={host}
        isMobile={false}
        canEdit
        onAdd={onAdd}
        onRemove={onRemove}
        onClose={onClose}
        {...props}
      />,
    );
  });
  const button = (label: string) => Array.from(document.querySelectorAll("button"))
    .find((element) => element.textContent?.includes(label) || element.getAttribute("aria-label")?.includes(label));
  const click = (label: string) => act(async () => { button(label)!.click(); });
  const pick = (...names: string[]) => act(async () => {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: names.map((name) => new File(["data"], name)) });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const press = (key: string) => act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  const alerts = () => document.querySelector('[role="alert"]')?.textContent ?? "";

  it("lists the files and takes a reference off without touching the file", async () => {
    await render();
    expect(button("合同.pdf")!.textContent).toContain("1.5 KB");
    await click("diagram.attachments.remove:合同.pdf");
    expect(onRemove).toHaveBeenCalledWith("f1");
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it("uploads several files one after another into the diagram's space", async () => {
    let finish!: (value: FileItem) => void;
    mocks.upload.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await render({ attachments: [] });
    expect(document.body.textContent).toContain("diagram.attachments.empty");
    await pick("a.txt", "b.txt");
    expect(mocks.upload).toHaveBeenCalledOnce();
    expect(mocks.upload.mock.calls[0][0]).toBe(MAP);
    expect(document.querySelector('[role="status"]')!.textContent).toBe("diagram.attachments.uploading:a.txt");
    expect(button("diagram.attachments.upload")!.disabled).toBe(true);
    await act(async () => finish(item("id-a", "a.txt")));
    expect(onAdd.mock.calls).toEqual([
      [{ id: "id-a", name: "a.txt", mimeType: "text/plain", size: 4 }],
      [{ id: "id-b.txt", name: "b.txt", mimeType: "text/plain", size: 4 }],
    ]);
    expect(document.querySelector('[role="status"]')).toBeNull();
  });

  it("uploads only what still fits on the node and says so", async () => {
    const nine = Array.from({ length: 9 }, (_, index) => ({ ...contract, id: `f${index}`, name: `${index}.pdf` }));
    await render({ attachments: nine });
    await pick("a.txt", "b.txt");
    expect(mocks.upload).toHaveBeenCalledOnce();
    expect(alerts()).toContain("diagram.attachments.limit:10");
    await render({ attachments: [...nine, contract] });
    expect(button("diagram.attachments.upload")!.disabled).toBe(true);
    expect(button("diagram.attachments.library")!.disabled).toBe(true);
  });

  it("keeps going after a failed upload and names the file that failed", async () => {
    mocks.upload.mockRejectedValueOnce(new Error("文件过大"));
    await render();
    await pick("big.iso", "ok.txt");
    expect(alerts()).toContain("diagram.attachments.uploadFailed:big.iso|文件过大");
    expect(onAdd).toHaveBeenCalledOnce();
  });

  it("reports what happened to an upload that finishes after the panel is closed", async () => {
    let finish!: (value: FileItem) => void;
    mocks.upload.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    onAdd.mockReturnValue("gone");
    await render();
    await pick("late.txt");
    await act(async () => root.render(null));
    await act(async () => finish(item("late", "late.txt")));
    expect(onAdd).toHaveBeenCalledOnce();
    expect(mocks.toastError).toHaveBeenCalledWith("diagram.attachments.notAttached:late.txt");
  });

  it("picks an existing file; Escape and the back button step back to the list first", async () => {
    await render();
    await click("diagram.attachments.library");
    await settle();
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    await press("Escape");
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(button("合同.pdf")).toBeDefined();
    await click("diagram.attachments.library");
    await settle();
    await act(async () => { consumeMobileBack(); });
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    await click("diagram.attachments.library");
    await settle();
    await act(async () => document.querySelector<HTMLButtonElement>('[role="option"]')!.click());
    expect(mocks.attach).toHaveBeenCalledWith(MAP, "lib");
    expect(onAdd).toHaveBeenCalledWith({ id: "lib-copy", name: "图纸.txt", mimeType: "text/plain", size: 4 });
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    await press("Escape");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("opens and downloads a file through a freshly authorized address", async () => {
    await render();
    await click("合同.pdf");
    await settle();
    expect(mocks.get).toHaveBeenCalledWith("f1");
    expect(document.querySelector("[data-preview]")!.getAttribute("data-preview")).toBe("https://server.test/api/attachments/f1");
    expect(document.querySelector('[role="dialog"]')!.getAttribute("aria-label")).toBe("合同（最终版）.pdf");
    await click("diagram.attachments.download");
    expect(mocks.download).toHaveBeenCalledWith("https://server.test/api/attachments/f1", "合同（最终版）.pdf");
    expect(alerts()).toBe("");
    mocks.download.mockRejectedValueOnce(new Error("network"));
    await click("diagram.attachments.download");
    expect(alerts()).toBe("diagram.attachments.downloadFailed");
    expect(document.querySelector("[data-preview]")).not.toBeNull();
    await press("Escape");
    expect(document.querySelector("[data-preview]")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    [Object.assign(new Error("文件不存在"), { status: 404 }), "diagram.attachments.unavailable"],
    [new Error("Failed to fetch"), "diagram.attachments.loadFailed"],
  ])("explains why a file cannot be opened (%s)", async (error, message) => {
    mocks.get.mockRejectedValue(error);
    await render();
    await click("合同.pdf");
    await settle();
    expect(alerts()).toBe(message);
    expect(button("diagram.attachments.download")).toBeUndefined();
  });

  it("says so when the content has not been synced yet", async () => {
    mocks.get.mockResolvedValue(detail({ contentPending: true }));
    await render();
    await click("合同.pdf");
    await settle();
    expect(alerts()).toBe("diagram.attachments.pending");
    expect(document.querySelector("[data-preview]")).toBeNull();
  });

  it("is view-only without edit rights and explains a space that takes no new files", async () => {
    await render({ canEdit: false });
    expect(button("diagram.attachments.upload")).toBeUndefined();
    expect(button("diagram.attachments.remove")).toBeUndefined();
    expect(button("合同.pdf")).toBeDefined();

    await render({ unavailable: "WORKSPACE_SYNC_UNSUPPORTED" });
    expect(document.body.textContent).toContain("diagram.attachments.syncUnsupported");
    expect(button("diagram.attachments.upload")).toBeUndefined();
    expect(button("diagram.attachments.remove")).toBeDefined();
    await render({ unavailable: "FEATURE_DISABLED" });
    expect(document.body.textContent).toContain("diagram.attachments.featureDisabled");
  });

  it("keeps canvas shortcuts away while open and hands the focus back afterwards", async () => {
    await render();
    await press("Delete");
    await click("合同.pdf");
    await settle();
    await press("Delete");
    expect(canvasShortcut).not.toHaveBeenCalled();
    await act(async () => root.render(null));
    expect(document.activeElement).toBe(host);
  });
});
