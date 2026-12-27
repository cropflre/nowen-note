import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KNOWLEDGE_TREE_PASSWORD_LOCKED_EVENT,
  KNOWLEDGE_TREE_PASSWORD_NOTES_LOCKED_EVENT,
} from "@/lib/knowledgeTreePassword";
import { markConvertedNote } from "@/lib/encryptedNotes/conversionBarrier";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { setCurrentWorkspace } from "@/lib/api/connection";
import type { OpenNoteTab } from "../AppContext";

vi.mock("@/lib/api", () => ({
  api: { getNotebooks: vi.fn(async () => []) },
  getCurrentWorkspace: () => localStorage.getItem("nowen-current-workspace") || "personal",
}));

import { AppProvider, useApp, useAppActions } from "../AppContext";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

function makeJwt(userId: string): string {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = btoa(JSON.stringify({ typ: "login", userId }));
  return `${header}.${payload}.sig`;
}

function makeTab(id: string, title: string, extra: Partial<OpenNoteTab> = {}): OpenNoteTab {
  return {
    id,
    title,
    notebookId: "nb-1",
    workspaceId: null,
    contentFormat: "tiptap-json",
    updatedAt: "2026-12-27T13:50:00.000Z",
    ...extra,
  };
}

describe("多标签页刷新保留与会话隔离", () => {
  let host: HTMLDivElement;
  let root: Root;
  let state!: ReturnType<typeof useApp>["state"];
  let actions!: ReturnType<typeof useAppActions>;

  function Probe() {
    state = useApp().state;
    actions = useAppActions();
    return null;
  }

  function mountApp(key = "session-1") {
    act(() => {
      root.render(
        <AppProvider key={key}>
          <Probe />
        </AppProvider>,
      );
    });
  }

  function simulateReload() {
    act(() => {
      root.unmount();
    });
    root = createRoot(host);
    mountApp();
  }

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem("nowen-token", makeJwt("user-alice"));
    setCurrentWorkspace("personal");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("打开多个标签页后刷新页面，保留全部已打开标签、顺序与置顶状态", () => {
    mountApp();
    act(() => {
      actions.openNoteTab(makeTab("note-1", "123123", { pinned: true }));
      actions.openNoteTab(makeTab("note-2", "第二个标题"));
      actions.openNoteTab(makeTab("note-3", "无标题笔记"));
    });
    expect(state.openNoteTabs.map((tab) => tab.id)).toEqual(["note-1", "note-2", "note-3"]);

    simulateReload();
    // 模拟刷新后 NoteDeepLinkBridge 重新加载当前路由笔记 note-3 并调用 openNoteTab。
    act(() => {
      actions.openNoteTab(makeTab("note-3", "无标题笔记（最新）"));
    });

    expect(state.openNoteTabs.map((tab) => ({ id: tab.id, title: tab.title, pinned: tab.pinned }))).toEqual([
      { id: "note-1", title: "123123", pinned: true },
      { id: "note-2", title: "第二个标题", pinned: undefined },
      { id: "note-3", title: "无标题笔记（最新）", pinned: undefined },
    ]);
  });

  it("关闭单个标签或关闭全部标签后刷新，不再恢复已关闭标签", () => {
    mountApp();
    act(() => {
      actions.openNoteTab(makeTab("note-1", "一"));
      actions.openNoteTab(makeTab("note-2", "二"));
      actions.openNoteTab(makeTab("note-3", "三"));
    });
    act(() => {
      actions.closeNoteTab("note-2");
    });

    simulateReload();
    expect(state.openNoteTabs.map((tab) => tab.id)).toEqual(["note-1", "note-3"]);

    act(() => {
      actions.clearNoteTabs();
    });
    simulateReload();
    expect(state.openNoteTabs).toEqual([]);
  });

  it("切换账号或登出时不会跨账号泄露已打开标签", () => {
    mountApp();
    act(() => {
      actions.openNoteTab(makeTab("alice-note-1", "Alice 机密"));
      actions.openNoteTab(makeTab("alice-note-2", "Alice 草稿"));
    });

    // 切换为另一账号 bob，应为空且读不到 alice 的标签。
    localStorage.setItem("nowen-token", makeJwt("user-bob"));
    simulateReload();
    expect(state.openNoteTabs).toEqual([]);

    // 显式登出（清空 token 并广播事件）应清空当前会话中缓存的标签。
    localStorage.setItem("nowen-token", makeJwt("user-alice"));
    simulateReload();
    expect(state.openNoteTabs.map((tab) => tab.id)).toEqual(["alice-note-1", "alice-note-2"]);

    localStorage.removeItem("nowen-token");
    act(() => {
      window.dispatchEvent(new CustomEvent("nowen:token-changed"));
    });
    localStorage.setItem("nowen-token", makeJwt("user-alice"));
    simulateReload();
    expect(state.openNoteTabs).toEqual([]);
  });

  it("切换工作区后清空标签，不跨空间残留", () => {
    mountApp();
    act(() => {
      actions.openNoteTab(makeTab("p-1", "个人笔记一"));
      actions.openNoteTab(makeTab("p-2", "个人笔记二"));
    });

    setCurrentWorkspace("workspace-team");
    act(() => {
      window.dispatchEvent(new CustomEvent("nowen:workspace-changed", { detail: { workspaceId: "workspace-team" } }));
      actions.clearNoteTabs();
    });

    simulateReload();
    expect(state.openNoteTabs).toEqual([]);

    // 切回个人空间后刷新，也不应复活切换前已被清空的旧会话标签。
    setCurrentWorkspace("personal");
    act(() => {
      window.dispatchEvent(new CustomEvent("nowen:workspace-changed", { detail: { workspaceId: "personal" } }));
      actions.clearNoteTabs();
    });
    simulateReload();
    expect(state.openNoteTabs).toEqual([]);
  });

  it("密码目录锁定后刷新页面不会复活受保护笔记标签", () => {
    mountApp();
    act(() => {
      actions.openNoteTab(makeTab("secret-1", "私密笔记"));
      actions.openNoteTab(makeTab("public-1", "普通笔记"));
    });

    act(() => {
      window.dispatchEvent(new CustomEvent(KNOWLEDGE_TREE_PASSWORD_NOTES_LOCKED_EVENT, {
        detail: { noteIds: ["secret-1"] },
      }));
    });
    simulateReload();
    expect(state.openNoteTabs.map((tab) => tab.id)).toEqual(["public-1"]);

    act(() => {
      window.dispatchEvent(new CustomEvent(KNOWLEDGE_TREE_PASSWORD_LOCKED_EVENT, {
        detail: { reason: "manual", folderIds: ["folder-1"] },
      }));
    });
    simulateReload();
    expect(state.openNoteTabs).toEqual([]);
  });

  it("已转为加密笔记的旧明文标签在刷新恢复时会被拦截过滤", () => {
    mountApp();
    act(() => {
      actions.openNoteTab(makeTab("plain-1", "普通笔记", { contentFormat: "markdown" }));
      actions.openNoteTab(makeTab("conv-1", "将要加密的笔记", { contentFormat: "markdown" }));
    });

    // 模拟另一个窗口已将该笔记转为加密，落下了 conversion barrier 标记。
    const scope = getOfflineQueueStorageKey();
    act(() => {
      markConvertedNote("conv-1", 2, scope);
    });
    simulateReload();
    expect(state.openNoteTabs.map((tab) => tab.id)).toEqual(["plain-1"]);
  });
});
