import React, { Suspense, useEffect, useRef } from "react";
import {
  detectShortcutPlatform,
  detectShortcutSurface,
  isShortcutAllowedInTarget,
  shortcutMatchesEvent,
} from "@/lib/shortcutRegistry";

const LazyCommandPalette = React.lazy(() => import("./CommandPalette"));

interface LazyCommandPaletteRuntimeProps {
  open: boolean;
  onClose: () => void;
}

/** SearchCenter and command-search helpers are not needed until the palette is actually opened. */
export default function LazyCommandPaletteRuntime(props: LazyCommandPaletteRuntimeProps) {
  const { open } = props;
  // Read before the palette focuses its input; closing it would otherwise drop the focus on the page body.
  const wasOpenRef = useRef(false);
  const returnFocusRef = useRef<Element | null>(null);
  if (open && !wasOpenRef.current) returnFocusRef.current = document.activeElement;
  wasOpenRef.current = open;
  useEffect(() => {
    if (open) return;
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (target instanceof HTMLElement && target.isConnected && document.activeElement === document.body) target.focus();
  }, [open]);

  // The palette listens for its own shortcut, but it is not loaded while closed: this shell has to open it.
  useEffect(() => {
    if (open) return;
    const platform = detectShortcutPlatform();
    const surface = detectShortcutSurface();
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shortcutMatchesEvent("command-palette", event, platform, surface)) return;
      if (!isShortcutAllowedInTarget("command-palette", event.target)) return;
      event.preventDefault();
      window.dispatchEvent(new CustomEvent("nowen:open-command-palette"));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  if (!props.open) return null;
  return (
    <Suspense fallback={null}>
      <LazyCommandPalette {...props} />
    </Suspense>
  );
}
