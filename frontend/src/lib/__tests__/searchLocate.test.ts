import { afterEach, describe, expect, it, vi } from "vitest";
import {
  consumeSearchLocate,
  hasActiveSearchLocate,
  peekSearchLocate,
  requestSearchLocate,
  resetSearchLocateForTests,
  subscribeSearchLocate,
} from "../searchLocate";

describe("searchLocate handoff", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetSearchLocateForTests();
  });

  it("delivers one-shot locate request to matching target and notifies live subscribers", () => {
    const received: Array<{ targetId: string; query: string }> = [];
    const unsubscribe = subscribeSearchLocate((req) => {
      received.push({ targetId: req.targetId, query: req.query });
    });

    const req = requestSearchLocate("note-1", "  考勤记录  ");
    expect(req).not.toBeNull();
    expect(req?.query).toBe("考勤记录");
    expect(received).toEqual([{ targetId: "note-1", query: "考勤记录" }]);

    expect(peekSearchLocate("note-2")).toBeNull();
    expect(consumeSearchLocate("note-2")).toBeNull();

    const consumed = consumeSearchLocate("note-1");
    expect(consumed?.query).toBe("考勤记录");
    expect(consumeSearchLocate("note-1")).toBeNull();

    unsubscribe();
  });

  it("ignores blank queries and suppresses reading-position restore during active locate window", () => {
    vi.useFakeTimers();
    expect(requestSearchLocate("note-1", "   ")).toBeNull();
    expect(hasActiveSearchLocate("note-1")).toBe(false);

    requestSearchLocate("note-1", "关键词");
    expect(hasActiveSearchLocate("note-1")).toBe(true);

    consumeSearchLocate("note-1");
    // 即使已消费，短时间内仍应抑制阅读位置恢复以免把定位结果拉回旧位置
    expect(hasActiveSearchLocate("note-1")).toBe(true);

    vi.advanceTimersByTime(4_000);
    expect(hasActiveSearchLocate("note-1")).toBe(false);
  });

  it("expires unconsumed requests after TTL", () => {
    vi.useFakeTimers();
    requestSearchLocate("note-9", "超时测试");
    vi.advanceTimersByTime(16_000);
    expect(consumeSearchLocate("note-9")).toBeNull();
  });
});
