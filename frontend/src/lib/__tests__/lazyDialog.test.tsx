import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { lazyDialog } from "../lazyDialog";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", () => ({ toast: { error: toastError } }));

type Props = { title: string; onClose: () => void };
const Dialog = ({ title, onClose }: Props) => <button data-testid="dialog" onClick={onClose}>{title}</button>;

describe("打开时才下载的弹窗", () => {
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

  const shown = () => host.querySelector<HTMLButtonElement>("[data-testid=dialog]");

  it("首次渲染才下载，再次打开直接同步显示并传递最新属性", async () => {
    const load = vi.fn(async () => ({ default: Dialog }));
    const LazyDialog = lazyDialog<Props>(load);
    expect(load).not.toHaveBeenCalled();
    const onClose = vi.fn();
    await act(async () => root.render(<LazyDialog title="第一次" onClose={onClose} />));
    expect(shown()?.textContent).toBe("第一次");
    await act(async () => root.render(<LazyDialog title="改名后" onClose={onClose} />));
    expect(shown()?.textContent).toBe("改名后");
    shown()!.click();
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => root.render(null));
    act(() => root.render(<LazyDialog title="第二次" onClose={onClose} />));
    expect(shown()?.textContent).toBe("第二次");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("下载失败时提示并关闭，再次打开会重新下载", async () => {
    const load = vi.fn<[], Promise<{ default: typeof Dialog }>>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch dynamically imported module"))
      .mockResolvedValue({ default: Dialog });
    const LazyDialog = lazyDialog<Props>(load);
    const onClose = vi.fn();
    await act(async () => root.render(<LazyDialog title="分享" onClose={onClose} />));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith(
      "无法连接服务器，请检查网络后重试。",
      6000,
      expect.objectContaining({ label: "刷新页面", onClick: expect.any(Function) }),
    );
    expect(shown()).toBeNull();

    await act(async () => root.render(null));
    await act(async () => root.render(<LazyDialog title="分享" onClose={onClose} />));
    expect(shown()?.textContent).toBe("分享");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("下载完成前已经关闭时不再弹出，也不报错", async () => {
    let fail!: (error: Error) => void;
    const LazyDialog = lazyDialog<Props>(() => new Promise((_resolve, reject) => { fail = reject; }));
    const onClose = vi.fn();
    await act(async () => root.render(<LazyDialog title="分享" onClose={onClose} />));
    await act(async () => root.render(null));
    await act(async () => fail(new Error("offline")));
    expect(onClose).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });
});
