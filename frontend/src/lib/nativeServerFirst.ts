/** 手机里已有可用结果时，最多为服务器停这么久。 */
export const SERVER_WAIT_MS = 1_500;
/** 等超时一次后，这段时间内直接用手机里的结果。 */
export const SLOW_SERVER_MS = 30_000;
const REFRESH_INTERVAL_MS = 10_000;
/** 一直没有回应的请求不能永远占着唯一的后台刷新名额。 */
const ABANDONED_MS = 60_000;

/** 断网、超时和网关错误都说明服务器没有给出答复；403、500 等是答复，不能当作离线。 */
export function isServerUnavailable(error: unknown): boolean {
  const { name, message, status, code } = (error || {}) as { name?: string; message?: string; status?: number; code?: string };
  if (status !== undefined) return status === 502 || status === 503 || status === 504;
  // 安卓的写请求不经过浏览器，连不上时错误码是系统的异常名，如 ConnectException。
  return name === "TimeoutError" || name === "AbortError" || /^(?:Connect|UnknownHost|NoRouteToHost|SocketTimeout|Socket)Exception$/.test(code || "")
    || (error instanceof TypeError && /failed to fetch|network request failed|load failed/i.test(message || ""));
}

/** 到时间还没有结果返回 false；请求本身继续进行。 */
export async function settledWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = await Promise.race([
    promise.then(() => true, () => true),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, ms)); }),
  ]);
  clearTimeout(timer);
  return settled;
}

interface ServerFirstSource<T> {
  /** 向服务器取结果并存好；changed 表示和之前存的不一样。 */
  load: () => Promise<{ value: T; changed: boolean }>;
  /** 手机里可用的结果；返回 null 表示没有，只能继续等服务器。 */
  saved: () => Promise<T | null>;
}

interface Flight {
  promise: Promise<{ value: unknown; changed: boolean }>;
  startedAt: number;
  settled: boolean;
  /** 界面已经先用了手机里的结果，回来后有变化要通知。 */
  late: boolean;
}

export function createServerFirstReads(onLateChange: () => void) {
  const flights = new Map<string, Flight>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const denied = new Set<string>();
  let slowUntil = 0;
  let disposed = false;

  const start = (key: string, load: ServerFirstSource<unknown>["load"], late = false): Flight => {
    const flight = { startedAt: Date.now(), settled: false, late } as Flight;
    flights.set(key, flight);
    flight.promise = load().then((result) => {
      denied.delete(key);
      flight.settled = true;
      if (flight.late && result.changed && !disposed) onLateChange();
      return result;
    }, (error) => {
      flight.settled = true;
      if ((error as { status?: number } | null)?.status === 403) {
        const first = !denied.has(key);
        denied.add(key);
        if (flight.late && first && !disposed) onLateChange();
      }
      throw error;
    });
    flight.promise.catch(() => undefined);
    return flight;
  };

  const refreshLater = (key: string, load: ServerFirstSource<unknown>["load"]): void => {
    if (timers.has(key) || disposed) return;
    const last = flights.get(key);
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      const current = flights.get(key);
      if (current && !current.settled && Date.now() - current.startedAt < ABANDONED_MS) refreshLater(key, load);
      else start(key, load, true);
    }, !last ? 0 : Math.max(last.settled ? 0 : 1_000, last.startedAt + REFRESH_INTERVAL_MS - Date.now())));
  };

  return {
    async read<T>(key: string, { load, saved }: ServerFirstSource<T>): Promise<{ value: T; online: boolean }> {
      if (Date.now() < slowUntil && !denied.has(key)) {
        const value = await saved();
        if (value !== null) {
          refreshLater(key, load);
          return { value, online: false };
        }
      }
      const flight = start(key, load);
      if (!await settledWithin(flight.promise, SERVER_WAIT_MS) && !denied.has(key)) {
        const value = await saved();
        if (value !== null && !flight.settled) {
          flight.late = true;
          slowUntil = Date.now() + SLOW_SERVER_MS;
          return { value, online: false };
        }
      }
      try {
        return { value: (await flight.promise).value as T, online: true };
      } catch (error) {
        const value = isServerUnavailable(error) ? await saved() : null;
        if (value === null) throw error;
        return { value, online: false };
      }
    },
    /** 刚在服务器上改过东西，手机里的结果已经旧了，下一次先问服务器。 */
    expectChange: () => { slowUntil = 0; },
    dispose: () => {
      disposed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
