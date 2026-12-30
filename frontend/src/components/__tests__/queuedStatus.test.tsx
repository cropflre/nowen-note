// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queue = vi.hoisted(() => ({ items: [] as Array<{ noteId: string }>, listeners: new Set<() => void>() }));
vi.mock("@/lib/api", () => ({ api: { getNotebooks: vi.fn(async () => []) } }));
vi.mock("@/lib/offlineQueue", () => ({
  getQueue: () => queue.items,
  subscribe: (listener: () => void) => { queue.listeners.add(listener); return () => queue.listeners.delete(listener); },
}));

import type { Note } from "@/types";
import { AppProvider, useApp, useAppActions } from "@/store/AppContext";
import { QueuedStatusWatcher } from "../editorPane/queuedStatus";

describe("待发队列和同步状态", () => {
  let host: HTMLDivElement;
  let root: Root;
  let actions: ReturnType<typeof useAppActions>;

  function Shown() {
    actions = useAppActions();
    const { state } = useApp("syncStatus", "lastSyncedAt");
    return <><output>{state.syncStatus}</output>{state.lastSyncedAt && <time />}</>;
  }
  const open = (noteId: string | null) => act(() => root.render(<AppProvider><Shown /><QueuedStatusWatcher noteId={noteId} /></AppProvider>));
  const setQueue = (...noteIds: string[]) => act(() => {
    queue.items = noteIds.map((noteId) => ({ noteId }));
    queue.listeners.forEach((listener) => listener());
  });

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    queue.items = [];
    queue.listeners.clear();
    host = document.createElement("div");
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it("DCC-001: 换到另一篇还没送出的笔记，照样显示等待发送，不因为清掉上一篇的状态就说已经同步", () => {
    for (const status of ["queued", "error", "saving", "saved"] as const) {
      setQueue();
      open("上一篇");
      act(() => actions.setSyncStatus(status));
      setQueue("这一篇");
      open("这一篇");
      expect(host.textContent, status).toBe("queued");
    }
  });

  it("DCC-001: 后面一次保存成功了，前面的字还在队列里，就仍显示等待发送；全部送到以后才说已经同步", () => {
    setQueue("这一篇");
    open("这一篇");
    for (const status of ["saved", "idle"] as const) {
      act(() => actions.setSyncStatus(status));
      expect(host.textContent, status).toBe("queued");
    }
    expect(host.querySelector("time")).toBeNull();
    setQueue("别的笔记");
    expect(host.textContent).toBe("idle");
    expect(host.querySelector("time")).not.toBeNull();
  });

  it("DCC-001: 切换到锁定笔记后不沿用上一篇的保存回执", () => {
    open("上一篇");
    act(() => actions.setActiveNote({ id: "上一篇" } as Note));
    act(() => {
      actions.setSyncStatus("saved");
      actions.setLastSynced("2026-12-22T00:00:00Z");
      actions.setActiveNote({ id: "上一篇", version: 2 } as Note);
    });
    expect(host.querySelector("time")).not.toBeNull();
    act(() => actions.setActiveNote({ id: "锁定笔记", isLocked: 1 } as Note));
    expect(host.querySelector("time")).toBeNull();
    expect(host.textContent).toBe("idle");
  });

  it("正在保存和出错的提示不被队列盖住，换一篇没有待发内容的笔记就恢复平常", () => {
    setQueue("这一篇");
    open("这一篇");
    for (const status of ["saving", "error"] as const) {
      act(() => actions.setSyncStatus(status));
      expect(host.textContent).toBe(status);
    }
    open("下一篇");
    expect(host.textContent).toBe("idle");
    act(() => actions.setSyncStatus("error"));
    open(null);
    expect(host.textContent).toBe("idle");
  });
});
