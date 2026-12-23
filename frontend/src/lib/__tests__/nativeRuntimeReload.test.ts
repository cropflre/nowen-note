import { afterEach, describe, expect, it, vi } from "vitest";
import { reloadApp, setBeforeReload } from "../nativeRuntimeReload";

describe("统一的重载入口", () => {
  afterEach(() => { setBeforeReload(null); vi.useRealTimers(); });

  it("网页和桌面端没有收尾动作，直接重载", async () => {
    const navigate = vi.fn();
    await reloadApp(navigate);
    expect(navigate).toHaveBeenCalledOnce();
  });

  it("手机上等本机库收尾完成后才重载，收尾报错也照样重载", async () => {
    let finish!: () => void;
    const navigate = vi.fn();
    setBeforeReload(() => new Promise<void>((resolve) => { finish = resolve; }));
    const pending = reloadApp(navigate);
    await Promise.resolve();
    expect(navigate).not.toHaveBeenCalled();
    finish();
    await pending;
    expect(navigate).toHaveBeenCalledOnce();

    setBeforeReload(async () => { throw new Error("close failed"); });
    await reloadApp(navigate);
    expect(navigate).toHaveBeenCalledTimes(2);
  });

  it("收尾一直不结束时，最多等 1.5 秒也要重载", async () => {
    vi.useFakeTimers();
    const navigate = vi.fn();
    setBeforeReload(() => new Promise<void>(() => undefined));
    const pending = reloadApp(navigate);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(navigate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(navigate).toHaveBeenCalledOnce();
  });
});
