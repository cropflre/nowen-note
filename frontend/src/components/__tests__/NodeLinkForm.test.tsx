// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getNotes: vi.fn(), searchNotes: vi.fn(), getNoteSlim: vi.fn(), currentWorkspace: vi.fn(() => "personal"),
}));
vi.mock("@/lib/api", () => ({
  api: { getNotes: mocks.getNotes, searchNotes: mocks.searchNotes, getNoteSlim: mocks.getNoteSlim },
  getCurrentWorkspace: mocks.currentWorkspace,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import NodeLinkForm from "@/components/diagram/NodeLinkForm";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("node link form", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onSave = vi.fn();
  const onOpenNote = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.currentWorkspace.mockReturnValue("personal");
    mocks.getNotes.mockResolvedValue([
      { id: "old", title: "旧笔记", updatedAt: "2026-12-01 08:00:00" },
      { id: "new", title: "工艺说明", updatedAt: "2026-12-12T08:00:00.000Z" },
      { id: "blank", title: "", updatedAt: "2026-12-02 08:00:00" },
      // 文件管理存放上传文件用的占位笔记，用户不该看到它。
      { id: "holder", title: "未归档文件", updatedAt: "2026-12-12 09:00:00", isArchived: 1 },
    ]);
    mocks.searchNotes.mockResolvedValue([{ id: "hit", title: "搜到的笔记", updatedAt: "" }]);
    mocks.getNoteSlim.mockResolvedValue({ id: "new", title: "工艺说明" });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const render = async (value = "", workspaceId: string | null = null) => {
    await act(async () => root.render(
      <NodeLinkForm key={value} value={value} workspaceId={workspaceId} isMobile={false} onSave={onSave} onOpenNote={onOpenNote} />,
    ));
    await wait(0);
  };
  const type = async (label: string, text: string) => {
    await act(async () => {
      const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await wait(300);
  };
  const click = (label: string) => act(async () => {
    Array.from(host.querySelectorAll("button")).find((button) => button.textContent!.includes(label))!.click();
  });
  const notes = () => Array.from(host.querySelectorAll("li")).map((item) => item.textContent);

  it("saves an address, adding https only when there is no scheme", async () => {
    await render();
    await type("diagram.link.url", "  example.com/a ");
    await click("common.save");
    expect(onSave).toHaveBeenLastCalledWith("https://example.com/a");
    await type("diagram.link.url", "mailto:a@example.com");
    await click("common.save");
    expect(onSave).toHaveBeenLastCalledWith("mailto:a@example.com");
    await type("diagram.link.url", "javascript://%0aalert(1)");
    await click("common.save");
    expect(onSave).toHaveBeenLastCalledWith("https://javascript://%0aalert(1)");
  });

  it("offers recent notes first and stores the chosen one as an in-app path", async () => {
    await render();
    expect(notes()).toEqual(["工艺说明", "diagram.link.untitled", "旧笔记"]);
    expect(mocks.getNotes).toHaveBeenCalledWith({ sortBy: "recent", limit: "20" });
    await click("工艺说明");
    expect(onSave).toHaveBeenCalledWith("/notes/new");
  });

  it("looks only in the diagram's own space", async () => {
    await render("", "team");
    expect(mocks.getNotes).toHaveBeenLastCalledWith({ sortBy: "recent", limit: "20", workspaceId: "team" });
    await type("diagram.link.searchNotes", "合同");
    expect(mocks.searchNotes).toHaveBeenLastCalledWith("合同", 20, "team");
    expect(notes()).toEqual(["搜到的笔记"]);

    // 个人空间的图在团队空间里打开时，也要明确去找个人笔记。
    mocks.currentWorkspace.mockReturnValue("team");
    await render("x", null);
    expect(mocks.getNotes).toHaveBeenLastCalledWith({ sortBy: "recent", limit: "20", workspaceId: "personal" });
  });

  it("shows which note is linked and can take the link off", async () => {
    await render("/notes/new");
    expect(mocks.getNoteSlim).toHaveBeenCalledWith("new");
    expect(host.querySelector("[data-linked-note]")!.textContent).toContain("工艺说明");
    expect(host.querySelector<HTMLInputElement>('input[aria-label="diagram.link.url"]')!.value).toBe("");
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-linked-note] button[title="diagram.link.openNote"]')!.click(); });
    expect(onOpenNote).toHaveBeenCalledWith("new");
    expect(onSave).not.toHaveBeenCalled();
    await click("diagram.link.unlink");
    expect(onSave).toHaveBeenCalledWith("");
  });

  it("still lets the user take off a link to a note they cannot read", async () => {
    mocks.getNoteSlim.mockRejectedValue(new Error("404"));
    await render("/notes/new");
    expect(host.querySelector("[data-linked-note]")!.textContent).toContain("diagram.link.noteUnavailable");
    expect(host.querySelector('[title="diagram.link.openNote"]')).toBeNull();
    await click("diagram.link.unlink");
    expect(onSave).toHaveBeenCalledWith("");
  });

  it("explains an empty result and a failed load", async () => {
    mocks.searchNotes.mockResolvedValue([]);
    await render();
    await type("diagram.link.searchNotes", "没有");
    expect(host.textContent).toContain("diagram.link.noNotes");
    mocks.searchNotes.mockRejectedValue(new Error("offline"));
    await type("diagram.link.searchNotes", "出错");
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("diagram.link.notesFailed");
  });

  it("ignores an older search that answers last", async () => {
    let finishOld!: (value: unknown) => void;
    mocks.searchNotes.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }));
    await render();
    await type("diagram.link.searchNotes", "旧");
    await type("diagram.link.searchNotes", "新");
    await act(async () => finishOld([{ id: "stale", title: "过期结果", updatedAt: "" }]));
    expect(notes()).toEqual(["搜到的笔记"]);
  });
});
