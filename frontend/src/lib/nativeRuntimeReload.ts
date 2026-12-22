/** 停同步、等事务结束、关库最多等这么久，到时间也要重载，不能让用户卡在原页面。 */
const CLOSE_TIMEOUT_MS = 1_500;

let closeRuntime: (() => Promise<void>) | null = null;

/** 手机本机运行时登记自己的收尾动作；网页和桌面端没有登记，直接重载。 */
export function setBeforeReload(close: (() => Promise<void>) | null): void {
  closeRuntime = close;
}

/**
 * 重载页面的统一入口。安卓原生连接不随页面销毁：事务写到一半就重载，
 * 残留的事务会一直锁住本机库，所以先收尾再重载。
 */
export async function reloadApp(navigate: () => void | Promise<void> = () => window.location.reload()): Promise<void> {
  if (closeRuntime) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      closeRuntime().catch(() => undefined),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, CLOSE_TIMEOUT_MS); }),
    ]);
    clearTimeout(timer);
  }
  await navigate();
}
