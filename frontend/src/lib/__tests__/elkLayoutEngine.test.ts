import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Engine = new (options?: unknown) => { layout(graph: unknown, options?: unknown): Promise<unknown> };
const host = window as unknown as { ELK?: unknown };

function pendingScript(): HTMLScriptElement {
  const scripts = [...document.head.querySelectorAll<HTMLScriptElement>("script[src*='elk.bundled']")];
  expect(scripts).toHaveLength(1);
  return scripts[0];
}

describe("Mermaid ELK 排版引擎按需加载", () => {
  let ElkLayoutEngine: Engine;
  const created: unknown[] = [];

  beforeEach(async () => {
    vi.resetModules();
    created.length = 0;
    ElkLayoutEngine = (await import("../elkLayoutEngine")).default as Engine;
  });

  afterEach(() => {
    delete host.ELK;
    document.head.replaceChildren();
  });

  const installEngine = () => {
    host.ELK = class {
      constructor(options: unknown) { created.push(options); }
      layout(graph: unknown, options: unknown) { return Promise.resolve({ graph, options }); }
    };
  };

  it("第一次排版才加载脚本，多次排版只加载一次", async () => {
    const engine = new ElkLayoutEngine({ workerUrl: "unused" });
    expect(document.head.querySelector("script")).toBeNull();
    const first = engine.layout({ id: "a" }, { direction: "DOWN" });
    const second = new ElkLayoutEngine().layout({ id: "b" });
    installEngine();
    pendingScript().dispatchEvent(new Event("load"));
    await expect(first).resolves.toEqual({ graph: { id: "a" }, options: { direction: "DOWN" } });
    await expect(second).resolves.toEqual({ graph: { id: "b" }, options: undefined });
    expect(created).toEqual([{ workerUrl: "unused" }, undefined]);
  });

  it("加载失败时报告错误，恢复网络后可以重新加载", async () => {
    const engine = new ElkLayoutEngine();
    const failed = engine.layout({ id: "a" });
    pendingScript().dispatchEvent(new Event("error"));
    await expect(failed).rejects.toThrow("could not be loaded");
    expect(document.head.querySelector("script")).toBeNull();

    const retried = engine.layout({ id: "a" });
    installEngine();
    pendingScript().dispatchEvent(new Event("load"));
    await expect(retried).resolves.toMatchObject({ graph: { id: "a" } });
  });
});
