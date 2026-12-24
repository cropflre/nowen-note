import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AttachmentDetailDrawer from "../attachmentDetail/AttachmentDetailDrawer";
import NoteAttachmentsPanel from "../NoteAttachmentsPanel";
import { ConfirmProvider } from "../ui/confirm";
import i18n from "@/i18n";

const detail = { id: "file-1", filename: "合同.pdf", mimeType: "application/pdf", size: 5, createdAt: "2026-11-19T00:00:00Z",
  category: "file", url: "/api/attachments/file-1", folderId: null, folderName: null, references: [], primaryNote: null, canManage: true };
vi.mock("@/lib/api", () => ({
  api: { files: { get: async () => detail, list: async () => ({ items: [detail] }), folders: async () => [] } },
  getCurrentWorkspace: () => "personal", resolveAttachmentUrl: (url: string) => url,
}));
vi.mock("@/components/attachmentPreview/AttachmentPreview", () => ({ default: () => null }));
vi.mock("@/components/fileExplorer/AssetTagEditor", () => ({ default: () => null }));
vi.mock("@/components/fileExplorer/AssetDescription", () => ({ default: () => null }));
vi.mock("@/components/PluginInspector", () => ({ default: () => null }));

let root: Root;
let opener: HTMLButtonElement;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  await i18n.changeLanguage("zh-CN");
  opener = document.body.appendChild(document.createElement("button"));
  opener.focus();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const escape = () => act(async () => {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
});
const click = (label: string) => act(async () => {
  [...document.querySelectorAll("button")].find((button) => (button.textContent || button.title).trim() === label)!.click();
});
const shows = (text: string) => document.body.textContent!.includes(text);

it("附件详情按 Esc 关闭，改名框和移除确认框先关自己，关闭后焦点回到原处", async () => {
  function Host() {
    const [id, setId] = React.useState<string | null>("file-1");
    return <ConfirmProvider><AttachmentDetailDrawer attachmentId={id} onClose={() => setId(null)} showDelete /></ConfirmProvider>;
  }
  await act(async () => root.render(<Host />));
  expect(document.activeElement).not.toBe(opener);

  await click("重命名");
  await escape();
  expect(document.querySelector('input[maxlength="255"]')).toBeNull();
  expect(shows("文件详情")).toBe(true);

  await click("移入回收站");
  expect(document.querySelectorAll("[role=dialog],[role=alertdialog]").length).toBeGreaterThan(1);
  await escape();
  expect(shows("文件详情")).toBe(true);

  await escape();
  expect(shows("文件详情")).toBe(false);
  expect(document.activeElement).toBe(opener);
});

it("文件管理页右侧的详情栏不抢焦点也不响应 Esc，放大后按 Esc 先还原", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(min-width: 1280px)", addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const onClose = vi.fn();
  await act(async () => root.render(<AttachmentDetailDrawer attachmentId="file-1" onClose={onClose} embedded />));
  expect(document.activeElement).toBe(opener);
  await escape();
  await click("放大查看（适合 docx 等文档）");
  expect(document.activeElement).not.toBe(opener);
  await escape();
  expect(document.querySelector('[title^="放大查看"]')).not.toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

it("从附件列表打开的详情先关，再按一次才关列表", async () => {
  const onClose = vi.fn();
  await act(async () => root.render(<NoteAttachmentsPanel noteId="note" noteTitle="笔记" onClose={onClose} />));
  await click("详情");
  expect(shows("文件详情")).toBe(true);
  await escape();
  expect(shows("文件详情")).toBe(false);
  expect(onClose).not.toHaveBeenCalled();
  await escape();
  expect(onClose).toHaveBeenCalledOnce();
});
