import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import BuiltinModuleView from "@/components/BuiltinModuleView";
import { useUserPreferences } from "@/hooks/useUserPreferences";
import { isNavigationModuleVisible } from "@/lib/navigationVisibility";
import { OPEN_NOTIFICATIONS_EVENT } from "@/lib/workspaceIssueNavigation";
import type { NotificationCenterProps } from "./NotificationCenter";

/**
 * Loads the notification center for the unread badge in the sidebar. With that entry hidden there is no badge, so
 * neither its code nor its polling starts until something opens it.
 */
export default function NotificationCenterHost(props: Omit<NotificationCenterProps, "defaultOpen">) {
  const { prefs } = useUserPreferences();
  const [opened, setOpened] = useState(false);
  const close = useCallback(() => setOpened(false), []);
  useEffect(() => {
    const open = () => setOpened(true);
    window.addEventListener(OPEN_NOTIFICATIONS_EVENT, open);
    return () => window.removeEventListener(OPEN_NOTIFICATIONS_EVENT, open);
  }, []);
  if (!opened && !isNavigationModuleVisible("notifications", prefs.hiddenNavigationModules)) return null;
  return createPortal(
    <BuiltinModuleView<NotificationCenterProps & { onClose: () => void }>
      id="notifications" dialog={opened ? true : "background"} defaultOpen={opened} onClose={close} {...props}
    />,
    document.body,
  );
}
