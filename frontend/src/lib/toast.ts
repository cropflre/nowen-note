import i18n from "i18next";

// 轻量级 Toast 系统：事件总线 + 单例 Toaster 组件消费
// 不依赖第三方库，支持 success / error / info / warning 四种类型

export type ToastType = "success" | "error" | "info" | "warning";

export interface ToastItem {
  id: number;
  type: ToastType;
  message: string;
  duration: number;
  action?: ToastAction;
}

export interface ToastAction {
  label: string;
  onClick: () => void;
}

type Listener = (items: ToastItem[]) => void;

type RecentToast = {
  id: number;
  createdAt: number;
};

const DUPLICATE_TOAST_WINDOW_MS = 900;

/** 连不上服务器时浏览器、安卓和桌面端给的英文原话，安卓的还带着服务器地址。 */
const UNREACHABLE = /^(?:failed to fetch$|load failed$|network request failed|networkerror when attempting|failed to connect to|unable to resolve host|(?:connect )?time(?:out|d out)$|software caused connection abort|connection reset|unexpected end of stream|(?:native|desktop) http request (?:timed out|failed))/i;

/** 给用户看的错误原因：连不上服务器时换成当前语言的说法。 */
export function readableError(text: string): string {
  return UNREACHABLE.test(text) ? i18n.t("auth.serverUnreachable") || text : text;
}

let items: ToastItem[] = [];
let seq = 1;
const listeners = new Set<Listener>();
const recentByKey = new Map<string, RecentToast>();

function emit() {
  // 复制一份，避免订阅端直接持有内部引用
  const snapshot = items.slice();
  listeners.forEach((l) => l(snapshot));
}

function toastKey(type: ToastType, message: string): string {
  return `${type}\u0000${message}`;
}

function remove(id: number) {
  items = items.filter((it) => it.id !== id);
  for (const [key, recent] of recentByKey) {
    if (recent.id === id) recentByKey.delete(key);
  }
  emit();
}

function push(type: ToastType, text: string, duration = 2800, action?: ToastAction): number {
  const message = readableError(text);
  const now = Date.now();
  const key = toastKey(type, message);
  const recent = recentByKey.get(key);

  // Android WebView can dispatch both touch/click paths before React finishes
  // disabling a create button. Keep the first notification and collapse only the
  // near-simultaneous duplicates; later legitimate messages remain visible.
  if (
    recent
    && now - recent.createdAt < DUPLICATE_TOAST_WINDOW_MS
    && items.some((item) => item.id === recent.id)
  ) {
    return recent.id;
  }

  const id = seq++;
  items = [...items, { id, type, message, duration, ...(action ? { action } : {}) }];
  recentByKey.set(key, { id, createdAt: now });
  emit();
  if (duration > 0) {
    window.setTimeout(() => remove(id), duration);
  }
  return id;
}

export const toast = {
  success: (message: string, duration?: number, action?: ToastAction) => push("success", message, duration, action),
  error: (message: string, duration?: number, action?: ToastAction) => push("error", message, duration, action),
  info: (message: string, duration?: number, action?: ToastAction) => push("info", message, duration, action),
  warning: (message: string, duration?: number, action?: ToastAction) => push("warning", message, duration, action),
  dismiss: (id: number) => remove(id),
};

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  // 立即回送当前状态
  listener(items.slice());
  return () => { listeners.delete(listener); };
}
