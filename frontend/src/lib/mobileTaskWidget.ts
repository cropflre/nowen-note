import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { App } from "@capacitor/app";
import i18n from "@/i18n";
import { SERVER_URL_CHANGED_EVENT } from "./api.impl";
import { formatDateKeyInTimeZone } from "./dateTime";
import { isAndroidNativeRuntime, MOBILE_LOCAL_MODE_CHANGED_EVENT } from "./mobileLocalMode";
import { MOBILE_SYNC_APPLIED_EVENT, type MobileSyncAppliedDetail } from "./mobileSyncStatus";
import { MOBILE_TASK_WIDGET_CHANGED_EVENT, registerMobileTaskWidgetClear } from "./mobileTaskWidgetEvents";

interface TaskWidgetPlugin {
  getState(): Promise<{ placed: boolean }>;
  publish(options: { snapshot: string }): Promise<void>;
  takeOpenRequest(): Promise<{ pending: boolean }>;
  addListener(event: "openTasks", listener: () => void): Promise<PluginListenerHandle>;
}

const plugin = registerPlugin<TaskWidgetPlugin>("TaskWidget");
const isAvailable = () => isAndroidNativeRuntime() && Capacitor.isPluginAvailable("TaskWidget");

type ReadSnapshot = () => Promise<string>;

export function createTaskWidgetProjection(read: ReadSnapshot, publish: (snapshot: string) => Promise<void>) {
  let generation = 0;
  let queue = Promise.resolve();

  function write(snapshot: string, isCurrent: () => boolean) {
    queue = queue.catch(() => {}).then(async () => {
      if (!isCurrent()) return;
      await publish(snapshot);
    });
    return queue;
  }

  return {
    async refresh() {
      const revision = ++generation;
      const snapshot = await read();
      await write(snapshot, () => generation === revision);
    },
    clear() {
      generation++;
      return write("", () => true);
    },
  };
}

let started = false;

export function installMobileTaskWidget(): void {
  if (!isAvailable() || started) return;
  started = true;
  const projection = createTaskWidgetProjection(async () => {
    if (!(await plugin.getState()).placed) return "";
    // 首页只需要下面的打开监听，不能因此把整个手机本机库带进网页启动。
    const { readMobileTaskWidgetRows } = await import("./mobileLocalFirstRuntime");
    const today = formatDateKeyInTimeZone(new Date());
    const rows = await readMobileTaskWidgetRows(today);
    if (!rows) return "";
    return JSON.stringify(rows.map(({ title, dueDay }) => {
      const label = Array.from(title.replace(/\s+/g, " ").trim()).slice(0, 120).join("");
      return dueDay === today ? `${i18n.t("tasks.today")} · ${label}` : label;
    }));
  }, (snapshot) => plugin.publish({ snapshot }));

  let timer: number | undefined;
  const refresh = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => { void projection.refresh().catch(() => {}); }, 80);
  };
  const changeSession = () => {
    void projection.clear().catch(() => {});
    refresh();
  };

  registerMobileTaskWidgetClear(projection.clear);

  window.addEventListener("nowen:token-changed", changeSession);
  window.addEventListener(SERVER_URL_CHANGED_EVENT, changeSession);
  window.addEventListener(MOBILE_LOCAL_MODE_CHANGED_EVENT, changeSession);
  window.addEventListener("nowen:workspace-changed", changeSession);
  window.addEventListener(MOBILE_TASK_WIDGET_CHANGED_EVENT, refresh);
  window.addEventListener(MOBILE_SYNC_APPLIED_EVENT, (event) => {
    const detail = (event as CustomEvent<MobileSyncAppliedDetail>).detail;
    if (detail?.tasksChanged !== false && (!detail?.scopeKey || detail.scopeKey === "personal")) refresh();
  });
  void App.addListener("appStateChange", ({ isActive }) => { if (isActive) refresh(); }).catch(() => {});
  i18n.on("languageChanged", refresh);
  refresh();
}

export function listenForMobileTaskWidgetOpen(open: () => void): () => void {
  if (!isAvailable()) return () => {};
  let active = true;
  const consume = async () => {
    if (!active) return;
    const result = await plugin.takeOpenRequest();
    if (active && result.pending) open();
  };
  const listener = plugin.addListener("openTasks", () => { void consume().catch(() => {}); });
  void listener.then(consume).catch(() => {});
  return () => {
    active = false;
    void listener.then((handle) => handle.remove()).catch(() => {});
  };
}
