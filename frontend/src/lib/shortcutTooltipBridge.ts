import {
  appendShortcutToTooltip,
  detectShortcutPlatform,
  detectShortcutSurface,
  resolveShortcutCommandIdByTooltipLabel,
} from "./shortcutRegistry";
import { SHORTCUT_OVERRIDES_CHANGED_EVENT } from "./shortcutOverrides";

function readTooltipBase(element: HTMLElement): string {
  const title = element.getAttribute("title")?.trim();
  const previousEnhanced = element.dataset.shortcutEnhancedTitle;
  const previousBase = element.dataset.shortcutBaseTitle;
  if (title && previousEnhanced && title === previousEnhanced && previousBase) return previousBase;
  return title || element.getAttribute("aria-label")?.trim() || "";
}

function restoreBaseTooltip(element: HTMLElement, baseTitle: string): boolean {
  const previousEnhanced = element.dataset.shortcutEnhancedTitle;
  const currentTitle = element.getAttribute("title")?.trim();
  delete element.dataset.shortcutBaseTitle;
  delete element.dataset.shortcutEnhancedTitle;
  if (!previousEnhanced || currentTitle !== previousEnhanced) return false;
  element.setAttribute("title", baseTitle);
  return true;
}

/** Adds registry-backed shortcut hints to existing toolbar titles without editing large editors. */
export function enhanceShortcutTooltips(root: ParentNode = document): number {
  const platform = detectShortcutPlatform();
  const surface = detectShortcutSurface();
  let enhancedCount = 0;
  root.querySelectorAll<HTMLElement>("[title], [aria-label]").forEach((element) => {
    const baseTitle = readTooltipBase(element);
    if (!baseTitle || !resolveShortcutCommandIdByTooltipLabel(baseTitle)) return;
    const enhancedTitle = appendShortcutToTooltip(baseTitle, platform, surface);
    if (enhancedTitle === baseTitle) {
      if (restoreBaseTooltip(element, baseTitle)) enhancedCount += 1;
      return;
    }
    if (element.dataset.shortcutBaseTitle !== baseTitle) element.dataset.shortcutBaseTitle = baseTitle;
    if (element.dataset.shortcutEnhancedTitle !== enhancedTitle) element.dataset.shortcutEnhancedTitle = enhancedTitle;
    if (element.getAttribute("title") !== enhancedTitle) {
      element.setAttribute("title", enhancedTitle);
      enhancedCount += 1;
    }
  });
  return enhancedCount;
}

export function installShortcutTooltipBridge(): () => void {
  let raf: number | null = null;
  const schedule = () => {
    if (raf != null) return;
    raf = window.requestAnimationFrame(() => {
      raf = null;
      enhanceShortcutTooltips(document);
    });
  };
  schedule();
  const observer = new MutationObserver(schedule);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["title", "aria-label"],
  });
  window.addEventListener(SHORTCUT_OVERRIDES_CHANGED_EVENT, schedule);
  return () => {
    observer.disconnect();
    window.removeEventListener(SHORTCUT_OVERRIDES_CHANGED_EVENT, schedule);
    if (raf != null) window.cancelAnimationFrame(raf);
  };
}
