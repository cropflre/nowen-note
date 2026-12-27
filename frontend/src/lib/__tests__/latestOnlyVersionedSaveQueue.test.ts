import { describe, expect, it, vi } from "vitest";
import { LatestOnlyVersionedSaveQueue } from "../latestOnlyVersionedSaveQueue";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("LatestOnlyVersionedSaveQueue", () => {
  it("serializes one note, coalesces pending snapshots and chains ACK versions", async () => {
    const first = deferred<{ version: number }>();
    const second = deferred<{ version: number }>();
    const firstStarted = deferred<void>();
    const secondStarted = deferred<void>();
    const calls: Array<{ payload: { content?: string; title?: string }; version: number }> = [];
    let concurrent = 0;
    let maxConcurrent = 0;

    const send = vi.fn(async (
      _noteId: string,
      payload: { content?: string; title?: string },
      version: number,
    ) => {
      calls.push({ payload, version });
      if (calls.length === 1) firstStarted.resolve();
      if (calls.length === 2) secondStarted.resolve();
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      try {
        return await (calls.length === 1 ? first.promise : second.promise);
      } finally {
        concurrent -= 1;
      }
    });

    const queue = new LatestOnlyVersionedSaveQueue(
      send,
      (previous, next) => ({ ...previous, ...next }),
    );
    const p1 = queue.enqueue({ key: "n1", baseVersion: 10, payload: { content: "A", title: "old" } });
    await firstStarted.promise;
    const p2 = queue.enqueue({ key: "n1", baseVersion: 10, payload: { content: "B" } });
    const p3 = queue.enqueue({ key: "n1", baseVersion: 10, payload: { title: "new" } });

    expect(calls).toEqual([{ payload: { content: "A", title: "old" }, version: 10 }]);
    first.resolve({ version: 11 });
    await secondStarted.promise;

    expect(calls).toEqual([
      { payload: { content: "A", title: "old" }, version: 10 },
      { payload: { content: "B", title: "new" }, version: 11 },
    ]);
    expect(maxConcurrent).toBe(1);

    second.resolve({ version: 12 });
    const results = await Promise.all([p1, p2, p3]);
    expect(results.map((item) => item.payload)).toEqual([
      { content: "B", title: "new" },
      { content: "B", title: "new" },
      { content: "B", title: "new" },
    ]);
    expect(results.map((item) => item.result.version)).toEqual([12, 12, 12]);
    expect(queue.getConfirmedVersion("n1")).toBe(12);
  });

  it("单独的写法（块级保存）排在同一个队列里，后面的整篇保存接着它推进到的版本", async () => {
    const patched = deferred<{ version: number }>();
    const send = vi.fn(async (_key: string, _payload: { content?: string; title?: string }, version: number) => ({ version: version + 1 }));
    const queue = new LatestOnlyVersionedSaveQueue(send, (previous, next) => ({ ...previous, ...next }));
    const sendPatch = vi.fn<[number], Promise<{ version: number }>>(() => patched.promise);

    const patch = queue.enqueue({ key: "n1", baseVersion: 4, payload: { title: "标题", content: "甲" }, send: sendPatch });
    const whole = queue.enqueue({ key: "n1", baseVersion: 4, payload: { content: "甲乙" } });
    expect(sendPatch).toHaveBeenCalledWith(4);
    expect(send).not.toHaveBeenCalled();
    patched.resolve({ version: 5 });
    await Promise.all([patch, whole]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("n1", { content: "甲乙" }, 5);
  });

  it("排队时又有新内容，块级保存说不全了，改送合并后的整篇", async () => {
    const first = deferred<{ version: number }>();
    const send = vi.fn((_key: string, _payload: { content?: string; title?: string }, version: number) =>
      (version === 4 ? first.promise : Promise.resolve({ version: version + 1 })));
    const queue = new LatestOnlyVersionedSaveQueue(send, (previous, next) => ({ ...previous, ...next }));
    const sendPatch = vi.fn(async (version: number) => ({ version: version + 1 }));

    const saves = [
      queue.enqueue({ key: "n1", baseVersion: 4, payload: { content: "甲" } }),
      queue.enqueue({ key: "n1", baseVersion: 4, payload: { content: "甲乙" }, send: sendPatch }),
      queue.enqueue({ key: "n1", baseVersion: 4, payload: { title: "新标题" } }),
    ];
    first.resolve({ version: 5 });
    await Promise.all(saves);
    expect(sendPatch).not.toHaveBeenCalled();
    expect(send).toHaveBeenLastCalledWith("n1", { content: "甲乙", title: "新标题" }, 5);
  });

  it("说得出哪篇还有没确认的内容：在路上的和排队的合在一起，得到回音或失败后就没有了", async () => {
    const first = deferred<{ version: number }>();
    const second = deferred<{ version: number }>();
    const send = vi.fn((_key: string, _payload: { content?: string; title?: string }, version: number) =>
      (version === 4 ? first.promise : second.promise));
    const queue = new LatestOnlyVersionedSaveQueue(send, (previous, next) => ({ ...previous, ...next }));
    expect(queue.getUnconfirmed("n1")).toBeNull();

    const one = queue.enqueue({ key: "n1", baseVersion: 4, payload: { title: "标题", content: "甲" } });
    expect(queue.getUnconfirmed("n1")).toEqual({ version: 4, payload: { title: "标题", content: "甲" } });
    const two = queue.enqueue({ key: "n1", baseVersion: 4, payload: { content: "甲乙" } });
    expect(queue.getUnconfirmed("n1")).toEqual({ version: 4, payload: { title: "标题", content: "甲乙" } });
    expect(queue.getUnconfirmed("n2")).toBeNull();

    first.resolve({ version: 5 });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(queue.getUnconfirmed("n1")).toEqual({ version: 5, payload: { content: "甲乙" } });
    second.reject(new Error("offline"));
    await expect(Promise.all([one, two])).rejects.toThrow("offline");
    expect(queue.getUnconfirmed("n1")).toBeNull();
  });

  it("只送改动部分没送成时原位改送整篇，排在后面的并进来，不会有别的保存抢在前面", async () => {
    const patch = deferred<{ version: number }>();
    const send = vi.fn(async (_key: string, _payload: { content?: string; title?: string }, version: number) => ({ version: version + 1 }));
    const queue = new LatestOnlyVersionedSaveQueue(send, (previous, next) => ({ ...previous, ...next }));

    const alone = queue.enqueue({ key: "n1", baseVersion: 4, payload: { content: "甲" }, send: async () => { throw new Error("conflict"); } });
    await expect(alone).resolves.toMatchObject({ baseVersion: 4, result: { version: 5 } });
    expect(send).toHaveBeenLastCalledWith("n1", { content: "甲" }, 4);

    const first = queue.enqueue({ key: "n1", baseVersion: 5, payload: { content: "甲乙" }, send: () => patch.promise });
    const second = queue.enqueue({ key: "n1", baseVersion: 5, payload: { title: "标题" } });
    patch.reject(new Error("conflict"));
    await expect(Promise.all([first, second])).resolves.toMatchObject([{ result: { version: 6 } }, { result: { version: 6 } }]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith("n1", { content: "甲乙", title: "标题" }, 5);
  });

  it("allows different notes to save independently", async () => {
    const gates = new Map<string, ReturnType<typeof deferred<{ version: number }>>>();
    const bothStarted = deferred<void>();
    let concurrent = 0;
    let maxConcurrent = 0;
    const queue = new LatestOnlyVersionedSaveQueue<string, { version: number }>(
      async (noteId) => {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        const gate = deferred<{ version: number }>();
        gates.set(noteId, gate);
        if (gates.size === 2) bothStarted.resolve();
        try {
          return await gate.promise;
        } finally {
          concurrent -= 1;
        }
      },
    );

    const p1 = queue.enqueue({ key: "n1", baseVersion: 1, payload: "one" });
    const p2 = queue.enqueue({ key: "n2", baseVersion: 7, payload: "two" });
    await bothStarted.promise;

    expect(maxConcurrent).toBe(2);
    gates.get("n1")!.resolve({ version: 2 });
    gates.get("n2")!.resolve({ version: 8 });
    await Promise.all([p1, p2]);
  });

  it("rejects the in-flight and pending batches without advancing the confirmed version", async () => {
    const first = deferred<{ version: number }>();
    const firstStarted = deferred<void>();
    let calls = 0;
    const queue = new LatestOnlyVersionedSaveQueue<string, { version: number }>(
      async () => {
        calls += 1;
        firstStarted.resolve();
        return first.promise;
      },
    );

    const p1 = queue.enqueue({ key: "n1", baseVersion: 5, payload: "first" });
    await firstStarted.promise;
    const p2 = queue.enqueue({ key: "n1", baseVersion: 5, payload: "latest" });
    const resultsPromise = Promise.allSettled([p1, p2]);
    first.reject(Object.assign(new Error("conflict"), { code: "VERSION_CONFLICT" }));

    const results = await resultsPromise;
    expect(results.every((result) => result.status === "rejected")).toBe(true);
    expect(calls).toBe(1);
    expect(queue.getConfirmedVersion("n1")).toBe(5);
  });

  it("rejects unconfirmed writes instead of reporting them as saved", async () => {
    const queue = new LatestOnlyVersionedSaveQueue<string, { version: number }>(
      async (_noteId, _payload, version) => ({ version }),
    );

    await expect(queue.enqueue({ key: "n1", baseVersion: 4, payload: "draft" }))
      .rejects.toMatchObject({ code: "SAVE_NOT_CONFIRMED", saveBaseVersion: 4 });
  });

  it("accepts a locally preserved pending conflict without pretending it is an ACK", async () => {
    const queue = new LatestOnlyVersionedSaveQueue<string, { version: number; __syncPending?: boolean }>(
      async (_noteId, _payload, version) => ({ version, __syncPending: true }),
    );

    await expect(queue.enqueue({ key: "n1", baseVersion: 4, payload: "draft" }))
      .resolves.toMatchObject({
        baseVersion: 4,
        result: { version: 4, __syncPending: true },
      });
    expect(queue.getConfirmedVersion("n1")).toBe(4);
  });

  it("accepts a newer base after a real conflict is resolved", async () => {
    let fail = true;
    const calls: number[] = [];
    const queue = new LatestOnlyVersionedSaveQueue<string, { version: number }>(
      async (_noteId, _payload, version) => {
        calls.push(version);
        if (fail) throw Object.assign(new Error("conflict"), { code: "VERSION_CONFLICT" });
        return { version: version + 1 };
      },
    );

    await expect(queue.enqueue({ key: "n1", baseVersion: 2, payload: "old" }))
      .rejects.toMatchObject({ code: "VERSION_CONFLICT", saveBaseVersion: 2 });

    fail = false;
    await expect(queue.enqueue({ key: "n1", baseVersion: 9, payload: "resolved" }))
      .resolves.toMatchObject({ baseVersion: 9, result: { version: 10 } });
    expect(calls).toEqual([2, 9]);
  });
});

it("blocks library restart when a save fails while waiting for multiple notes", async () => {
  const first = deferred<{ version: number }>();
  const second = deferred<{ version: number }>();
  const queue = new LatestOnlyVersionedSaveQueue(key => key === "a" ? first.promise : second.promise);
  const a = queue.enqueue({ key: "a", baseVersion: 1, payload: "a" });
  const b = queue.enqueue({ key: "b", baseVersion: 1, payload: "b" });
  const drain = queue.whenAllIdle();
  first.resolve({ version: 2 });
  await a;
  second.reject(new Error("save failed"));
  await expect(b).rejects.toThrow("save failed");
  await expect(drain).rejects.toThrow("SAVE_NOT_CONFIRMED");
});
