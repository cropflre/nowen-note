import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";

const mocks = vi.hoisted(() => ({
  getNote: vi.fn(), updateNote: vi.fn(), setNoteIcon: vi.fn(), encrypt: vi.fn(),
  t: (key: string) => key,
}));
const note = {
  id: "note-1", title: "会议记录", content: "", contentText: "", notebookId: "from",
  workspaceId: null, version: 3, isLocked: 0,
};

vi.mock("@/store/AppContext", () => ({
  useApp: () => ({ state: {
    activeNote: null,
    notebooks: [{ id: "from", name: "收件箱", parentId: null }, { id: "to", name: "归档", parentId: null }],
  } }),
  useAppActions: () => ({ updateNoteInList: vi.fn(), updateNoteTab: vi.fn(), removeNoteFromList: vi.fn(), refreshNotes: vi.fn(), refreshNotebooks: vi.fn() }),
}));
vi.mock("@/lib/api", () => ({
  api: {
    getNote: mocks.getNote, updateNote: mocks.updateNote, getMe: async () => ({ id: "me", username: "me" }),
  },
  getCurrentWorkspace: () => "personal",
}));
vi.mock("@/lib/exportService", () => ({}));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/noteIcons", () => ({
  getCachedNoteIcon: () => "📌", refreshNoteIcons: async () => undefined, setNoteIcon: mocks.setNoteIcon,
}));
vi.mock("@/lib/excelApi", () => ({ isExcelCreationEnabled: async () => false }));
vi.mock("@/lib/knowledgeTreeDuplicateAsChild", () => ({
  resolveDuplicableKnowledgeTreeNote: async () => null, duplicateKnowledgeTreeNoteAsChild: vi.fn(),
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: { getPermissions: async () => ({
  direct: [], inheritsFromParent: null, accessMode: "inherit", isExplicit: false,
  currentUserAccess: { source: "owner", capabilities: { canManageMembers: true } },
}) } }));
vi.mock("@/lib/encryptedNotes/workerClient", () => ({ runEncryptedContentOperation: mocks.encrypt }));
vi.mock("@/lib/encryptedNotes/useAutoLock", () => ({ useEncryptedAutoLock: () => undefined }));
vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => undefined },
  useTranslation: () => ({ t: mocks.t, i18n: { language: "zh-CN" } }),
}));

import ContextMenu from "@/components/ContextMenu";
import EncryptedNoteCreateDialog from "@/components/EncryptedNoteCreateDialog";
import { KnowledgeTreeCreateDropdown } from "@/components/KnowledgeTreeCreateDropdown";
import KnowledgeTreePermissionsDialog from "@/components/KnowledgeTreePermissionsDialog";
import NoteIconPickerModal from "@/components/NoteIconPickerModal";
import RenameContextNoteModal from "@/components/RenameContextNoteModal";
import { TableGridPicker } from "@/components/TableGridPicker";
import TagColorPopover from "@/components/TagColorPopover";
import { HolidayCalendarSettings } from "@/components/calendar/HolidayCalendarSettings";
import { SortMenu } from "@/components/noteList/SortMenu";
import { ConfirmProvider, choose, confirm, prompt } from "@/components/ui/confirm";
import { useContextMenu } from "@/hooks/useContextMenu";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const never = () => new Promise<never>(() => undefined);
const anchor = { current: document.createElement("button") };
const createMenu = { parentId: null, anchor: new DOMRect(0, 0, 40, 40) };
const onClose = vi.fn();

const overlays: Array<[string, React.ReactElement]> = [
  ["重命名", <RenameContextNoteModal noteId="note-1" initialTitle="会议记录" onClose={onClose} />],
  ["设置图标", <NoteIconPickerModal noteId="note-1" onClose={onClose} />],
  ["新建加密笔记", <EncryptedNoteCreateDialog parentId={null} onClose={onClose} />],
  ["成员与权限", <KnowledgeTreePermissionsDialog node={{ id: "node", title: "会议记录" } as KnowledgeTreeNode} onClose={onClose} onChanged={vi.fn()} />],
  ["新建菜单", <KnowledgeTreeCreateDropdown menu={createMenu} onClose={onClose} onCreate={vi.fn()} onCreateFromTemplate={vi.fn()} onImport={vi.fn()} />],
  ["排序菜单", <SortMenu value={{ by: "updatedAt", dir: "desc" }} onChange={vi.fn()} onClose={onClose} anchorRef={anchor}
    showNoteTime onToggleShowTime={vi.fn()} showDividers={false} onToggleDividers={vi.fn()} />],
  ["标签颜色", <TagColorPopover x={10} y={10} currentColor="#fff" onPick={vi.fn()} onClose={onClose} />],
];

describe("笔记列表弹出的浮层响应手机返回键", () => {
  let root: Root;
  let host: HTMLDivElement;
  const render = (node: React.ReactNode) => act(async () => root.render(node));
  const back = async () => {
    let consumed = false;
    await act(async () => { consumed = consumeMobileBack(); });
    return consumed;
  };
  const button = (label: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label)!;
  async function type(input: HTMLInputElement, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getNote.mockResolvedValue(note);
    mocks.updateNote.mockImplementation(never);
    mocks.setNoteIcon.mockImplementation(never);
    mocks.encrypt.mockImplementation(never);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
  });

  it.each(overlays)("%s：返回键只关闭浮层本身", async (_name, overlay) => {
    await render(overlay);
    expect(await back()).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
    await render(null);
    expect(await back()).toBe(false);
  });

  it("自己管开关的小菜单：打开时返回键收起它，收起后不再拦下返回键", async () => {
    await render(<TableGridPicker iconSize={16} onPick={vi.fn()} />);
    expect(await back()).toBe(false);
    await act(async () => host.querySelector("button")!.click());
    const grid = () => !!document.querySelector(".cursor-pointer");
    expect(grid()).toBe(true);
    expect(await back()).toBe(true);
    expect(grid()).toBe(false);
    expect(await back()).toBe(false);

    await render(<HolidayCalendarSettings year={2026} variant="popover" />);
    const details = host.querySelector("details")!;
    await act(async () => { details.open = true; details.dispatchEvent(new Event("toggle")); });
    expect(await back()).toBe(true);
    expect(details.open).toBe(false);
  });

  it("保存还没结束时拦下返回键，但不关闭弹窗", async () => {
    await render(<RenameContextNoteModal noteId="note-1" onClose={onClose} />);
    await type(document.querySelector("input")!, "新的标题");
    await act(async () => button("editorExtra.save").click());
    expect(mocks.updateNote).toHaveBeenCalledOnce();
    expect(await back()).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    await render(<NoteIconPickerModal noteId="note-1" onClose={onClose} />);
    await act(async () => button("editorExtra.iconRemove").click());
    expect(mocks.setNoteIcon).toHaveBeenCalledOnce();
    expect(await back()).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("从目录树菜单打开的移动窗口：移动途中不关闭，平时返回键关闭", async () => {
    function TreeMenu() {
      const { menu, menuRef, openMenuAt, closeMenu } = useContextMenu();
      return <>
        <button onClick={() => openMenuAt(10, 10, "note-1", "note")}>打开菜单</button>
        <ContextMenu {...menu} menuRef={menuRef} onAction={closeMenu}
          items={[{ id: "open", label: "打开" }, { id: "trash", label: "移入回收站" }]} />
      </>;
    }
    const openMove = async () => {
      await act(async () => button("打开菜单").click());
      await act(async () => {
        button("noteList.moveTo").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      });
    };
    await render(<TreeMenu />);
    await openMove();
    expect(document.body.textContent).toContain("归档");
    expect(await back()).toBe(true);
    expect(document.body.textContent).not.toContain("归档");

    await openMove();
    const target = [...document.querySelectorAll("button")].find((item) => item.textContent?.includes("归档"))!;
    await act(async () => target.click());
    await act(async () => button("noteList.moveButton").click());
    expect(mocks.updateNote).toHaveBeenCalledWith("note-1", { notebookId: "to" });
    expect(await back()).toBe(true);
    expect(document.body.textContent).toContain("归档");
  });

  it("确认框按返回键等于取消，叠了几层就先关最上面一层", async () => {
    await render(<ConfirmProvider><div /></ConfirmProvider>);
    let results!: [Promise<boolean>, Promise<string | null>, Promise<string | null>];
    await act(async () => {
      results = [confirm({ title: "移入回收站？" }), prompt({ title: "保存为模板" }), choose({ title: "保留哪一份？", choices: [] })];
    });
    const settled: number[] = [];
    results.forEach((result, index) => void result.then(() => settled.push(index)));
    expect(await back()).toBe(true);
    expect(settled).toEqual([2]);
    expect(await back()).toBe(true);
    expect(settled).toEqual([2, 1]);
    expect(await back()).toBe(true);
    await expect(Promise.all(results)).resolves.toEqual([false, null, null]);
    expect(await back()).toBe(false);
  });

  it("重新渲染不会打乱浮层的先后，返回键始终先关最上面的", async () => {
    const closed: string[] = [];
    let rerender!: () => void;
    function Page() {
      const [, setCount] = useState(0);
      rerender = () => setCount((count) => count + 1);
      return <RenameContextNoteModal noteId="note-1" onClose={() => closed.push("重命名")} />;
    }
    await render(<ConfirmProvider><Page /></ConfirmProvider>);
    await act(async () => { void confirm({ title: "放弃修改？" }).then(() => closed.push("确认框")); });
    await act(async () => rerender());
    await back();
    expect(closed).toEqual(["确认框"]);
    await back();
    expect(closed).toEqual(["确认框", "重命名"]);
  });

  it("触摸新建菜单外的笔记只收起菜单，鼠标沿用原来的行为", async () => {
    const openCard = vi.fn();
    function Page() {
      const [open, setOpen] = useState(true);
      return <>
        <button onClick={openCard}>另一篇笔记</button>
        <button onClick={() => setOpen(true)}>重新打开</button>
        <KnowledgeTreeCreateDropdown menu={open ? createMenu : null} onClose={() => setOpen(false)}
          onCreate={vi.fn()} onCreateFromTemplate={vi.fn()} onImport={vi.fn()} />
      </>;
    }
    const tap = (pointerType: string) => act(async () => {
      const down = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
      Object.defineProperty(down, "pointerType", { value: pointerType });
      const card = button("另一篇笔记");
      card.dispatchEvent(down);
      card.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    });
    await render(<Page />);
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    await tap("touch");
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(openCard).not.toHaveBeenCalled();
    await tap("touch");
    expect(openCard).toHaveBeenCalledOnce();

    await act(async () => button("重新打开").click());
    await tap("mouse");
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(openCard).toHaveBeenCalledTimes(2);
  });
});
