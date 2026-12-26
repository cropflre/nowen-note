import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  hasEditorSplitMirrorSubscribers,
  registerEditorSplitMirrorSubscriber,
} from "@/lib/editorSplitMirror";

const listeners = vi.hoisted(() => new Map<string, Set<(msg: unknown) => void>>());

vi.mock("@/lib/realtime", () => ({
  realtime: {
    connect: vi.fn(),
    isOpen: () => true,
    getSelfUserId: () => "u-self",
    getConnectionId: () => "conn-self",
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    setPresence: vi.fn(),
    setEditing: vi.fn(),
    on: (event: string, fn: (msg: unknown) => void) => {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(fn);
      return () => {
        set?.delete(fn);
      };
    },
  },
}));

vi.mock("@/lib/api", () => ({
  api: {
    getMe: vi.fn().mockResolvedValue({ id: "u-self", username: "self" }),
  },
}));

import { useRealtimeNote } from "@/hooks/useRealtimeNote";

function emitRealtime(event: string, payload: unknown) {
  for (const fn of listeners.get(event) ?? []) {
    fn(payload);
  }
}

describe("E02/E03 编辑器按键渲染隔离回归", () => {
  beforeEach(() => {
    listeners.clear();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  it("重复收到等价 presence 帧时 useRealtimeNote 不触发父组件重渲染", () => {
    let renderCount = 0;
    function Harness({ noteId }: { noteId: string }) {
      renderCount += 1;
      const { presenceUsers } = useRealtimeNote({ noteId, selfUserId: "u-self" });
      return <div data-count={presenceUsers.length} />;
    }

    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => {
      root.render(<Harness noteId="note-1" />);
    });
    const baseline = renderCount;

    act(() => {
      emitRealtime("presence", {
        noteId: "note-1",
        users: [{ userId: "u-self", username: "self", connectionId: "conn-self", editing: true }],
      });
      emitRealtime("presence", {
        noteId: "note-1",
        users: [{ userId: "u-self", username: "self", connectionId: "conn-self", editing: true }],
      });
    });
    expect(renderCount).toBe(baseline);

    act(() => {
      emitRealtime("presence", {
        noteId: "note-1",
        users: [
          { userId: "u-self", username: "self", connectionId: "conn-self", editing: true },
          { userId: "u-peer", username: "peer", connectionId: "conn-peer", editing: true },
        ],
      });
    });
    const afterPeerJoined = renderCount;
    expect(afterPeerJoined).toBe(baseline + 1);

    act(() => {
      emitRealtime("presence", {
        noteId: "note-1",
        users: [
          { userId: "u-self", username: "self", connectionId: "conn-self", editing: true },
          { userId: "u-peer", username: "peer", connectionId: "conn-peer", editing: true },
        ],
      });
    });
    expect(renderCount).toBe(afterPeerJoined);

    act(() => {
      root.unmount();
    });
  });

  it("editorSplitMirror 订阅计数准确维护且幂等释放", () => {
    expect(hasEditorSplitMirrorSubscribers()).toBe(false);
    const releaseA = registerEditorSplitMirrorSubscriber();
    const releaseB = registerEditorSplitMirrorSubscriber();
    expect(hasEditorSplitMirrorSubscribers()).toBe(true);
    releaseA();
    releaseA();
    expect(hasEditorSplitMirrorSubscribers()).toBe(true);
    releaseB();
    expect(hasEditorSplitMirrorSubscribers()).toBe(false);
  });
});
