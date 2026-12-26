import assert from "node:assert/strict";
import test from "node:test";
import { BoundedQueueOverflowError, BoundedTaskQueue } from "../src/lib/boundedTaskQueue";

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

test("BoundedTaskQueue caps concurrent executions and drains queued work in order", async () => {
  const queue = new BoundedTaskQueue({ concurrency: 2, maxQueued: 10 });
  let running = 0;
  let maxRunning = 0;
  const order: number[] = [];

  const tasks = [1, 2, 3, 4, 5].map((id) =>
    queue.run(async () => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      order.push(id);
      await delay(20);
      running -= 1;
      return id * 10;
    }),
  );

  const results = await Promise.all(tasks);
  assert.deepEqual(results, [10, 20, 30, 40, 50]);
  assert.equal(maxRunning, 2);
  assert.deepEqual(order, [1, 2, 3, 4, 5]);
  const stats = queue.getStats();
  assert.equal(stats.active, 0);
  assert.equal(stats.queued, 0);
  assert.equal(stats.completed, 5);
  assert.equal(stats.rejected, 0);
});

test("BoundedTaskQueue rejects overflow cleanly and supports AbortSignal cancellation", async () => {
  const queue = new BoundedTaskQueue({ concurrency: 1, maxQueued: 1 });
  let releaseFirst!: () => void;
  const firstDone = new Promise<void>((resolve) => { releaseFirst = resolve; });

  const t1 = queue.run(async () => {
    await firstDone;
    return "first";
  });

  const controller = new AbortController();
  const t2 = queue.run(async () => "second", { signal: controller.signal });

  await assert.rejects(
    () => queue.run(async () => "overflow"),
    (err) => err instanceof BoundedQueueOverflowError && err.code === "QUEUE_OVERFLOW",
  );

  controller.abort(new Error("cancelled-while-queued"));
  await assert.rejects(() => t2, /cancelled-while-queued/);

  // Cancelling t2 freed the queued slot so a new task can enqueue cleanly.
  const t3 = queue.run(async () => "third");
  releaseFirst();

  assert.equal(await t1, "first");
  assert.equal(await t3, "third");
  const stats = queue.getStats();
  assert.equal(stats.rejected, 1);
  assert.equal(stats.completed, 2);
  assert.equal(stats.active, 0);
});
