let portalHostSeq = 0;
const portalHostKeys = new WeakMap<HTMLElement, string>();

/**
 * 为任意 DOM Portal 容器生成与节点实例一一对应的稳定 key。
 * 当宿主容器被重建为新 DOM 节点时，React 会据此干净卸载旧 Portal 并挂载新 Portal，
 * 避免跨容器复用 Fiber 导致的 removeChild / insertBefore NotFoundError。
 */
export function getPortalHostKey(host: HTMLElement): string {
  let key = portalHostKeys.get(host);
  if (!key) {
    key = `nowen-portal-host-${++portalHostSeq}`;
    portalHostKeys.set(host, key);
  }
  return key;
}

/**
 * 延迟到 React 完成当前 commitDeletionEffects 之后再移除 Bridge 自建的 Portal 容器，
 * 避免在 React 尚未对容器执行 removeChild 前提前拆掉或清空容器。
 */
export function removeOwnedPortalHostSafely(host: HTMLElement | null | undefined): void {
  if (!host) return;
  const cleanup = () => {
    if (host.isConnected && host.childNodes.length === 0) {
      host.remove();
    }
  };
  if (typeof queueMicrotask === "function") {
    queueMicrotask(cleanup);
  } else {
    Promise.resolve().then(cleanup);
  }
}
