import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { SyncIndicator } from "@/components/editorPane/SyncIndicator";
import OfflineSyncRuntime from "@/components/OfflineSyncRuntime";
import UnsentEdits from "@/components/settings/UnsentEdits";
import { enqueue, getQueue, updateItem } from "@/lib/offlineQueue";
import { requestedSettingsTab } from "@/lib/settingsTarget";
import { getYjsPersistenceName } from "@/lib/yjsPersistenceName";
import { forgetUnsentCollab, rememberUnsentCollab } from "@/lib/yjsUnsentNotes";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(), retry: vi.fn(), sync: vi.fn(), saveAs: vi.fn(), discard: vi.fn(), saveFile: vi.fn(), deliver: vi.fn(),
  removeNoteFromList: vi.fn(), updateNoteInList: vi.fn(), removeNoteTab: vi.fn(), setActiveNote: vi.fn(), activeNote: null as null | { id: string },
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/components/ui/confirm", () => ({ confirm: mocks.confirm }));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/lib/generatedFileDownload", () => ({ saveGeneratedFile: mocks.saveFile }));
vi.mock("@/lib/localStore", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/localStore")>(),
  getNote: async (id: string) => ({ id, title: `缓存里的${id}` }),
}));
vi.mock("@/lib/syncEngine", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/syncEngine")>(), retryUnsentEdits: mocks.retry, syncNow: mocks.sync,
}));
vi.mock("@/lib/conflictResolution", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/conflictResolution")>(), saveUnsentEditAsNote: mocks.saveAs, discardUnsentEdit: mocks.discard,
}));
vi.mock("@/lib/yjsUnsentDelivery", () => ({ deliverUnsentCollab: mocks.deliver, readUnsentText: async (name: string) => `${name.slice(-1)} 的协同正文` }));
vi.mock("@/hooks/useNetworkStatus", () => ({ useNetworkStatus: () => undefined }));
vi.mock("@/store/AppContext", () => ({
  useAppActions: () => mocks,
  useAppStateRef: () => ({ current: { activeNote: mocks.activeNote } }),
}));

const readText = (blob: Blob) => new Promise<string>((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.readAsText(blob);
});
let host: HTMLDivElement;
let root: Root;
const edit = (noteId: string, body: Record<string, unknown> = { version: 1, title: noteId, content: "写了字" }) => {
  enqueue({ type: "updateNote", noteId, url: `/notes/${noteId}`, method: "PUT", body });
  return getQueue().find((item) => item.noteId === noteId)!.id;
};
const refuse = (id: string, errorCode: string, lastHttpStatus = 403) => updateItem(id, { blocked: true, errorCode, lastHttpStatus });
const row = (noteId: string) => host.querySelector<HTMLElement>(`[data-unsent-edit="${noteId}"]`)!;
const press = async (scope: Element, name: string) => {
  const button = [...scope.querySelectorAll("button")].find((item) => item.textContent === name);
  expect(button, name).toBeTruthy();
  await act(async () => { button!.click(); });
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("zh-CN");
  localStorage.clear();
  vi.clearAllMocks();
  mocks.activeNote = null;
  mocks.retry.mockResolvedValue({ pending: 0 });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("没有送到服务器的修改", () => {
  const show = async () => { await act(async () => { root.render(<UnsentEdits />); }); };

  it("没有要送的修改时什么都不显示，出现之后自己列出来", async () => {
    await show();
    expect(host.textContent).toBe("");
    await act(async () => { edit("甲"); });
    expect(row("甲").textContent).toContain("等待上传");
  });

  it("DCC-003: 逐条说明原因，还在自动重试的不要求处理，被拒绝的可以重试、另存或放弃", async () => {
    refuse(edit("甲"), "FORBIDDEN");
    updateItem(edit("乙"), { errorCode: "NETWORK_ERROR", retryable: true });
    updateItem(edit("丙", { isPinned: 1 }), { blocked: true, errorCode: "SOMETHING_NEW", lastHttpStatus: 422, message: "HTTP 422: 不认识" });
    await show();
    expect(row("甲").textContent).toContain("需要处理：你没有修改这篇笔记的权限");
    expect([...row("甲").querySelectorAll("button")].map((item) => item.textContent)).toEqual(["重试", "另存为新笔记", "放弃"]);
    expect(row("乙").textContent).toContain("会自动重试：连不上服务器");
    expect([...row("乙").querySelectorAll("button")].map((item) => item.textContent)).toEqual(["重试"]);
    // 只置顶过的没有正文可另存；标题从缓存里找。
    expect(row("丙").textContent).toContain("缓存里的丙");
    expect(row("丙").textContent).toContain("服务器没有接受（HTTP 422: 不认识）");
    expect([...row("丙").querySelectorAll("button")].map((item) => item.textContent)).toEqual(["重试", "放弃"]);
  });

  it("单条重试只送那一条，全部重试送全部；没送到时如实说", async () => {
    const id = edit("甲");
    refuse(id, "NOTE_LOCKED");
    await show();
    await press(row("甲"), "重试");
    expect(mocks.retry).toHaveBeenLastCalledWith(id);
    expect(mocks.toast.success).toHaveBeenLastCalledWith("修改都已送到服务器");
    mocks.retry.mockResolvedValue({ pending: 1 });
    await press(host, "全部重试");
    expect(mocks.retry).toHaveBeenLastCalledWith(undefined);
    expect(mocks.toast.info).toHaveBeenLastCalledWith("还是没有送到，原因见每条说明");
  });

  it("放弃前要确认，不确认就什么都不动", async () => {
    refuse(edit("甲"), "FORBIDDEN");
    await show();
    mocks.confirm.mockResolvedValueOnce(false);
    await press(row("甲"), "放弃");
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ danger: true, description: expect.stringContaining("「甲」") }));
    expect(mocks.discard).not.toHaveBeenCalled();
    mocks.confirm.mockResolvedValueOnce(true);
    await press(row("甲"), "放弃");
    expect(mocks.discard).toHaveBeenCalledWith(expect.objectContaining({ noteId: "甲" }));
    expect(mocks.removeNoteFromList).not.toHaveBeenCalled();
  });

  it("没建成的新笔记另存之后，页面上换成另存出来的那一篇", async () => {
    enqueue({ type: "createNote", noteId: "新", url: "/notes", method: "POST", body: { id: "新", title: "新笔记", content: "正文" } });
    refuse(getQueue()[0].id, "NOTEBOOK_TRASHED", 400);
    mocks.activeNote = { id: "新" };
    const copy = { id: "copy", title: "新笔记（未送达的修改）" };
    mocks.saveAs.mockResolvedValue(copy);
    await show();
    await press(row("新"), "另存为新笔记");
    expect(mocks.removeNoteFromList).toHaveBeenCalledWith("新");
    expect(mocks.removeNoteTab).toHaveBeenCalledWith("新");
    expect(mocks.setActiveNote).toHaveBeenCalledWith(copy);
    expect(mocks.toast.success).toHaveBeenLastCalledWith("已另存为「新笔记（未送达的修改）」");
  });

  it("另存失败时说明原因，这条修改还在", async () => {
    refuse(edit("甲"), "FORBIDDEN");
    mocks.saveAs.mockRejectedValue(new Error("磁盘满了"));
    await show();
    await press(row("甲"), "另存为新笔记");
    expect(mocks.toast.error).toHaveBeenLastCalledWith("磁盘满了");
    expect(row("甲")).toBeTruthy();
    expect(row("甲").querySelector("button")!.disabled).toBe(false);
  });

  it("导出的副本带着正文", async () => {
    edit("甲", { version: 1, title: "甲", content: "只在这台设备上的字" });
    await show();
    await press(host, "导出副本");
    const [blob, name] = mocks.saveFile.mock.calls[0] as [Blob, string];
    expect(name).toMatch(/^nowen-unsent-changes-.*\.json$/);
    expect(await readText(blob)).toContain("只在这台设备上的字");
  });

  it("DCC-003: 协同写下还没送到的也列出来，可以重试，导出时带着正文；别的账号的不显示", async () => {
    localStorage.setItem("nowen-token", `x.${btoa(JSON.stringify({ userId: "alice" }))}.x`);
    const name = getYjsPersistenceName("d", "alice");
    rememberUnsentCollab(name, "d");
    rememberUnsentCollab(getYjsPersistenceName("e", "bob"), "e");
    await show();
    expect([...host.querySelectorAll("[data-unsent-edit]")].map((item) => item.getAttribute("data-unsent-edit"))).toEqual(["d"]);
    expect(row("d").textContent).toContain("缓存里的d");
    expect(row("d").textContent).toContain("等待上传");
    await press(row("d"), "重试");
    expect(mocks.deliver).toHaveBeenCalledWith(expect.objectContaining({ userId: "alice" }), mocks.updateNoteInList);
    expect(mocks.toast.info).toHaveBeenLastCalledWith("还是没有送到，原因见每条说明");

    await press(host, "导出副本");
    expect(JSON.parse(await readText(mocks.saveFile.mock.calls[0][0]))).toMatchObject({ collaborative: [{ noteId: "d", content: "d 的协同正文" }] });

    mocks.deliver.mockImplementationOnce(async () => forgetUnsentCollab(name));
    await press(host, "全部重试");
    expect(mocks.toast.success).toHaveBeenLastCalledWith("修改都已送到服务器");
    expect(host.textContent).toBe("");
  });
});

describe("修改被服务器拒绝时的提示", () => {
  it("说一次并能直接去处理，同一条不反复提示，换了原因再说", async () => {
    await act(async () => { root.render(<OfflineSyncRuntime />); });
    const id = edit("甲");
    await act(async () => { updateItem(id, { errorCode: "NETWORK_ERROR" }); });
    expect(mocks.toast.error).not.toHaveBeenCalled();
    await act(async () => { refuse(id, "NOTE_LOCKED"); });
    await act(async () => { updateItem(id, { failedAt: 1 }); });
    expect(mocks.toast.error).toHaveBeenCalledTimes(1);
    expect(mocks.toast.error).toHaveBeenCalledWith("有 1 处修改没有送到服务器，需要你处理", 10_000, expect.objectContaining({ label: "去处理" }));

    const opened: unknown[] = [];
    const onOpen = (event: Event) => opened.push(requestedSettingsTab(event));
    window.addEventListener("nowen:open-settings", onOpen);
    mocks.toast.error.mock.calls[0][2].onClick();
    window.removeEventListener("nowen:open-settings", onOpen);
    expect(opened).toEqual(["diagnostics"]);

    await act(async () => { refuse(id, "FORBIDDEN"); });
    expect(mocks.toast.error).toHaveBeenCalledTimes(2);
  });

  it("编辑器的状态写明没有送到服务器和原因", async () => {
    const id = edit("甲");
    const show = () => act(async () => {
      root.render(<SyncIndicator syncStatus="queued" lastSyncedAt={null} noteUpdatedAt="2026-12-21 01:23:15" onManualSync={vi.fn()} noteId="甲" />);
    });
    await show();
    expect(host.textContent).toContain("待上传");
    await act(async () => { refuse(id, "FORBIDDEN"); });
    expect(host.textContent).toContain("没有送到服务器");
    expect(host.querySelector("button")!.title).toBe("你没有修改这篇笔记的权限。点击再试一次");
  });
});
