export const MOBILE_TASK_WIDGET_CHANGED_EVENT = "nowen:mobile-task-widget-changed";

let clearSnapshot: (() => Promise<void>) | undefined;

export function registerMobileTaskWidgetClear(clear: () => Promise<void>): void {
  clearSnapshot = clear;
}

export async function clearMobileTaskWidgetOnLogout(): Promise<void> {
  await clearSnapshot?.();
}

export function notifyMobileTaskWidgetChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(MOBILE_TASK_WIDGET_CHANGED_EVENT));
}
