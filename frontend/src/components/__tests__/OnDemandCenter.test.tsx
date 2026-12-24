import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import OnDemandCenter from "@/components/OnDemandCenter";
import i18n from "@/i18n";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", () => ({ toast: { error: toastError } }));

const EVENT = "nowen:test-open-center";

function Window() {
  const [opened, setOpened] = useState<string[]>([]);
  useEffect(() => {
    const open = (event: Event) => setOpened((list) => [...list, String((event as CustomEvent).detail?.id)]);
    window.addEventListener(EVENT, open);
    return () => window.removeEventListener(EVENT, open);
  }, []);
  return <p data-testid="window">{opened.join(",")}</p>;
}

const request = (id: string) => act(async () => { window.dispatchEvent(new CustomEvent(EVENT, { detail: { id } })); });

describe("低频窗口按需下载", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    toastError.mockClear();
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  const text = () => host.querySelector("[data-testid=window]")?.textContent;

  it("没有打开请求时不下载，下载期间的请求在窗口出现后依次补发", async () => {
    let finish!: (module: { default: typeof Window }) => void;
    const load = vi.fn(() => new Promise<{ default: typeof Window }>((resolve) => { finish = resolve; }));
    await act(async () => root.render(<OnDemandCenter openEvent={EVENT} load={load} />));
    expect(load).not.toHaveBeenCalled();
    await request("a");
    await request("b");
    expect(load).toHaveBeenCalledTimes(1);
    expect(text()).toBeUndefined();
    await act(async () => finish({ default: Window }));
    expect(text()).toBe("a,b");
    // 窗口出现后由它自己处理，不会重复收到。
    await request("c");
    expect(text()).toBe("a,b,c");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("下载失败时提示并通知等待方，再次打开会重新下载", async () => {
    const load = vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch dynamically imported module"))
      .mockResolvedValue({ default: Window });
    const onLoadFailed = vi.fn();
    await act(async () => root.render(<OnDemandCenter openEvent={EVENT} load={load} onLoadFailed={onLoadFailed} />));
    await request("a");
    expect(onLoadFailed).toHaveBeenCalledWith([{ id: "a" }]);
    expect(toastError).toHaveBeenCalledWith("无法连接服务器，请检查网络后重试。");
    expect(text()).toBeUndefined();
    await request("b");
    expect(load).toHaveBeenCalledTimes(2);
    expect(text()).toBe("b");
  });
});
