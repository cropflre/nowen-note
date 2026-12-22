import { Blocks } from "lucide-react";
import { useTranslation } from "react-i18next";
import { usePluginApps } from "@/hooks/usePluginApps";
import { pushAppPathState } from "@/lib/appPathNavigation";
import { useAppActions } from "@/store/AppContext";

export function PluginAppNavigation({
  showLabel,
  mode = "all",
}: {
  showLabel: boolean;
  mode?: "all" | "center" | "pinned";
}) {
  const { enabled, centerEnabled, pages, pinned } = usePluginApps(mode === "pinned");
  const { t } = useTranslation();
  const actions = useAppActions();
  if (!centerEnabled) return null;
  const open = (path: string) => { pushAppPathState(path); actions.setMobileSidebar(false); };
  // One entry for the whole Extension Center. The workbench is its "Dashboard" tab, so it has no second rail entry:
  // two entries opening the same page under the same title made users ask what the difference was.
  const centerEntry = mode === "pinned" ? [] : [{ runtimeId: "apps", title: t("pluginApps.title"), route: "/apps" }];
  const pinnedEntries = mode === "center" ? [] : (enabled ? pages.filter(pinned) : []);
  const entries = [...centerEntry, ...pinnedEntries];
  if (entries.length === 0) return null;
  return <>
    {entries.map(page => (
      <button key={page.runtimeId} data-mobile-drawer-rail-item="" type="button" title={page.title} aria-label={page.title} onClick={() => open(page.route)} className="flex w-10 min-h-10 flex-col items-center justify-center rounded-lg text-tx-secondary hover:bg-app-hover">
        <Blocks size={17} />{showLabel && <span className="max-w-full truncate text-[10px]">{page.title}</span>}
      </button>
    ))}
  </>;
}
