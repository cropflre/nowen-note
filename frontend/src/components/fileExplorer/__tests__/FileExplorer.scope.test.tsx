import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import FileExplorer from "../FileExplorer";

const state = vi.hoisted(() => ({
  filesList: vi.fn(), foldersList: vi.fn(), workspace: "personal", baseUrl: "/api", confirm: vi.fn(), removeFiles: vi.fn(), removeFolder: vi.fn(),
  createShare: vi.fn(), copyText: vi.fn(), aiAvailable: false,
}));
vi.mock("@/lib/aiConnection", () => ({ useAIConnectionAvailable: () => state.aiAvailable }));
vi.mock("react-i18next", () => ({ initReactI18next: { type: "3rdParty", init() {} }, useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/lib/api", () => ({
  getCurrentWorkspace: () => state.workspace, getServerUrl: () => "http://qa.local", getBaseUrl: () => state.baseUrl,
  resolveAttachmentUrl: (url: string) => url,
  api: {
    files: { organization: { list: async () => ({supported:false,canManageTags:false,tags:[],smartFolders:[]}) }, list: state.filesList, batchRemove: state.removeFiles },
    attachmentFolders: { list: state.foldersList, remove: state.removeFolder },
  },
}));
vi.mock("@/lib/offlineScope", () => ({ getOfflineQueueStorageKey: () => "qa-account" }));
vi.mock("@/store/AppContext", () => ({ useAppActions: () => ({}) }));
vi.mock("@/components/ui/confirm", () => ({ confirm: state.confirm }));
vi.mock("@/hooks/useFileUploadQueue", () => ({ useFileUploadQueue: () => ({ tasks: [] }) }));
vi.mock("@/components/attachmentDetail/AttachmentDetailDrawer", () => ({ default: () => null }));
vi.mock("@/components/FileMoveDialog", () => ({ default: () => null }));
vi.mock("@/lib/downloadFile", () => ({ downloadAttachment: vi.fn() }));
vi.mock("@/lib/clipboard", () => ({ copyText: state.copyText }));
vi.mock("@/lib/fileShareClipboard", () => ({ createStableFileShareUrl: state.createShare }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks(); state.workspace = "personal"; state.baseUrl = "/api"; state.aiAvailable = false;
  state.filesList.mockResolvedValue({items:[{id:"file-a",filename:"file.txt",mimeType:"text/plain",size:1,createdAt:"2026-10-15",folderId:null}],total:1});
  state.foldersList.mockResolvedValue({folders:[{id:"folder-a",name:"Folder A",parentId:null,fileCount:0}]});
  state.removeFiles.mockResolvedValue({ deleted: 1, failed: [] });
  state.removeFolder.mockResolvedValue({ success: true });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); localStorage.clear(); });

it("offers AI search only while the connection is available", async () => {
  const getAISearch = () => [...host.querySelectorAll("button")].find((button) => button.textContent === "assetAI.search");
  await act(async () => root.render(<FileExplorer />));
  expect(getAISearch()).toBeUndefined();
  expect(host.querySelector('input[aria-label="fileExplorer.search"]')).not.toBeNull();

  state.aiAvailable = true;
  await act(async () => root.render(<FileExplorer />));
  await act(async () => {
    getAISearch()!.click();
  });
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(document.body.querySelector('[role="dialog"][aria-label="assetAI.search"]')).not.toBeNull();

  state.aiAvailable = false;
  await act(async () => root.render(<FileExplorer />));
  expect(getAISearch()).toBeUndefined();
  expect(document.body.querySelector('[role="dialog"][aria-label="assetAI.search"]')).toBeNull();
});

it.each([
  { kind: "file", changeWorkspace: true }, { kind: "folder", changeWorkspace: true },
  { kind: "file", changeWorkspace: false }, { kind: "folder", changeWorkspace: false },
])("confirms $kind deletion only in its original workspace (changed: $changeWorkspace)", async ({ kind, changeWorkspace }) => {
  let resolve!: (confirmed: boolean) => void;
  state.confirm.mockImplementation(() => new Promise<boolean>((done) => { resolve = done; }));
  await act(async () => root.render(<FileExplorer />));
  await act(async () => {
    if (kind === "file") (host.querySelector('[aria-label="fileExplorer.actions"]') as HTMLButtonElement).click();
    else [...host.querySelectorAll("button")].find((button) => button.textContent === "Folder A")!
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((button) => button.textContent === (kind === "file" ? "assetTrash.move" : "fileExplorer.deleteFolder"))!.click();
  });
  expect(state.confirm).toHaveBeenCalledTimes(1);
  if (changeWorkspace) await act(async () => {
    state.workspace = "workspace-b";
    window.dispatchEvent(new Event("nowen:workspace-changed"));
  });
  await act(async () => resolve(true));
  expect(state.removeFiles).toHaveBeenCalledTimes(!changeWorkspace && kind === "file" ? 1 : 0);
  expect(state.removeFolder).toHaveBeenCalledTimes(!changeWorkspace && kind === "folder" ? 1 : 0);
});

it("refreshes synchronized file locations and folders only while the original identity is active",async()=>{
  await act(async()=>root.render(<FileExplorer/>));const calls=state.filesList.mock.calls.length;
  state.foldersList.mockResolvedValue({folders:[{id:"folder-a",name:"Renamed on another device",parentId:null,fileCount:0}]});
  await act(async()=>window.dispatchEvent(new CustomEvent("nowen:mobile-sync-applied")));
  expect(state.filesList.mock.calls.length).toBeGreaterThan(calls);expect(host.textContent).toContain("Renamed on another device");
  const latest=state.filesList.mock.calls.length;state.workspace="other-account-scope";
  await act(async()=>window.dispatchEvent(new CustomEvent("nowen:mobile-sync-applied")));
  expect(state.filesList).toHaveBeenCalledTimes(latest);
});

const publicImageUrl = "https://files.example/nowen/api/f/opaque-token.png";

async function clickImageCopyAction(format: "Markdown" | "Absolute") {
  state.filesList.mockResolvedValue({ items: [{
    id: "image-a", filename: "截图 [原图].png", category: "image", mimeType: "image/png", size: 1,
    url: "/api/attachments/image-a", createdAt: "2026-10-15", folderId: null,
  }], total: 1 });
  await act(async () => root.render(<FileExplorer />));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="fileExplorer.actions"]')!.click());
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((button) => button.textContent === `fileExplorer.copyPublic${format}Link`)!.click());
}

it.each([
  ["Markdown", String.raw`![截图 \[原图\].png](${publicImageUrl})`],
  ["Absolute", publicImageUrl],
] as const)("copies the server's public image URL as %s", async (format, expected) => {
  state.createShare.mockResolvedValueOnce(publicImageUrl);
  state.copyText.mockResolvedValueOnce(true);
  await clickImageCopyAction(format);
  expect(state.createShare).toHaveBeenCalledWith("image-a");
  expect(state.copyText).toHaveBeenCalledWith(expected);
});

it("does not copy a private fallback when public image sharing is denied", async () => {
  state.createShare.mockRejectedValueOnce(new Error("External access disabled"));
  await clickImageCopyAction("Absolute");
  expect(state.createShare).toHaveBeenCalledWith("image-a");
  expect(state.copyText).not.toHaveBeenCalled();
});

it("does not copy a public image URL after switching workspaces", async () => {
  let resolve!: (url: string) => void;
  state.createShare.mockImplementationOnce(() => new Promise<string>((done) => { resolve = done; }));
  await clickImageCopyAction("Absolute");
  await act(async () => {
    state.workspace = "workspace-b";
    window.dispatchEvent(new Event("nowen:workspace-changed"));
    resolve(publicImageUrl);
  });
  expect(state.copyText).not.toHaveBeenCalled();
});

it("copies a relative internal attachment link without leaking local desktop loopback port", async () => {
  state.baseUrl = "http://127.0.0.1:57892/api";
  state.copyText.mockResolvedValueOnce(true);
  await act(async () => root.render(<FileExplorer />));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="fileExplorer.actions"]')!.click());
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((button) => button.textContent === "fileExplorer.copyPrivateLink")!.click());
  expect(state.copyText).toHaveBeenCalledWith("/api/attachments/file-a");
});
