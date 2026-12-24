export type MobileBackOverlayLayer = "image-viewer" | "modal" | "sheet";

type MobileBackHandler = () => boolean | void;

interface MobileBackEntry {
  layer: MobileBackOverlayLayer;
  order: number;
  handler: MobileBackHandler;
}

const LAYER_PRIORITY: Record<MobileBackOverlayLayer, number> = {
  "image-viewer": 300,
  modal: 200,
  sheet: 200,
};

const handlers = new Map<symbol, MobileBackEntry>();
let registrationOrder = 0;

/**
 * 登记一个原生返回键可关闭的浮层。同一层级后打开的先关闭。
 * 返回 false 表示当前登记已经失效，允许继续尝试下一层；其他返回值均消费本次返回。
 */
export function registerMobileBackHandler(
  layer: MobileBackOverlayLayer,
  handler: MobileBackHandler,
): () => void {
  const id = Symbol(layer);
  handlers.set(id, { layer, order: ++registrationOrder, handler });
  return () => {
    handlers.delete(id);
  };
}

const MODAL_DIALOGS = '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]';

/** 对话框是否真的挡在屏幕上。已经关闭、移到屏幕外或正在淡出的不算，否则返回键会一直被它占住。 */
function isOnScreen(dialog: Element): boolean {
  const box = dialog.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0 || box.right <= 0 || box.bottom <= 0
    || box.left >= window.innerWidth || box.top >= window.innerHeight) return false;
  if (dialog.closest('[aria-hidden="true"], [inert]')) return false;
  if (window.getComputedStyle(dialog).visibility === "hidden") return false;
  for (let node: Element | null = dialog; node; node = node.parentElement) {
    if (Number(window.getComputedStyle(node).opacity || 1) < 0.5) return false;
  }
  return true;
}

/**
 * 没有登记的对话框（例如插件弹出的）：把返回当成 Esc 交给最上面那个，由它自己决定怎么关。
 * 关不掉（例如正在保存）也消费这次返回，不能越过它去操作下面的页面。
 */
function pressEscapeOnDialog(): boolean {
  const dialog = Array.from(document.querySelectorAll(MODAL_DIALOGS)).filter(isOnScreen).pop();
  if (!dialog) return false;
  const focused = document.activeElement;
  (focused && dialog.contains(focused) ? focused : dialog).dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }),
  );
  return true;
}

/** 每次原生返回最多执行一个关闭动作。 */
export function consumeMobileBack(): boolean {
  const entries = Array.from(handlers.values()).sort((left, right) => {
    const priority = LAYER_PRIORITY[right.layer] - LAYER_PRIORITY[left.layer];
    return priority || right.order - left.order;
  });

  for (const entry of entries) {
    try {
      if (entry.handler() !== false) return true;
    } catch (error) {
      console.error(`[mobile-back] ${entry.layer} handler failed`, error);
      // 高优先级浮层关闭失败时仍消费返回，避免意外穿透到文档列表或退出 App。
      return true;
    }
  }
  return pressEscapeOnDialog();
}
