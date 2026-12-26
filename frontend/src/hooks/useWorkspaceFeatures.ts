import { useEffect, useState } from "react";
import { api, getCurrentWorkspace } from "@/lib/api";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import type { WorkspaceFeaturesLoadStatus } from "@/lib/moduleRoutes";
import type { WorkspaceFeatures } from "@/types";

export interface WorkspaceFeaturesState {
  workspaceId: string;
  features: WorkspaceFeatures | null;
  status: WorkspaceFeaturesLoadStatus;
}

function initialWorkspaceFeaturesState(): WorkspaceFeaturesState {
  const workspaceId = getCurrentWorkspace() || "personal";
  const localDeviceMode = isMobileLocalMode();
  if (localDeviceMode || workspaceId === "personal") {
    return { workspaceId, features: null, status: "ready" };
  }
  return { workspaceId, features: null, status: "loading" };
}

/**
 * 订阅当前工作区的功能开关（三态：loading / ready / error）。
 * 个人空间与本地离线模式不发网络请求，同步返回 ready。
 */
export function useWorkspaceFeatures(): WorkspaceFeaturesState {
  const [state, setState] = useState<WorkspaceFeaturesState>(initialWorkspaceFeaturesState);

  useEffect(() => {
    let cancelled = false;
    let requestSeq = 0;

    const load = () => {
      const seq = ++requestSeq;
      const workspaceId = getCurrentWorkspace() || "personal";
      const localDeviceMode = isMobileLocalMode();

      if (localDeviceMode || workspaceId === "personal") {
        setState({ workspaceId, features: null, status: "ready" });
        return;
      }

      setState((previous) => ({
        workspaceId,
        features: previous.workspaceId === workspaceId ? previous.features : null,
        status: "loading",
      }));

      api.getWorkspaceFeatures(workspaceId)
        .then((features) => {
          if (cancelled || seq !== requestSeq) return;
          setState({ workspaceId, features, status: "ready" });
        })
        .catch(() => {
          if (cancelled || seq !== requestSeq) return;
          setState((previous) => ({
            workspaceId,
            features: previous.workspaceId === workspaceId ? previous.features : null,
            status: "error",
          }));
        });
    };

    load();
    window.addEventListener("nowen:workspace-changed", load);
    window.addEventListener("nowen:workspace-features-changed", load);
    window.addEventListener("nowen:token-changed", load);
    window.addEventListener("nowen:mobile-local-mode-changed", load);
    return () => {
      cancelled = true;
      window.removeEventListener("nowen:workspace-changed", load);
      window.removeEventListener("nowen:workspace-features-changed", load);
      window.removeEventListener("nowen:token-changed", load);
      window.removeEventListener("nowen:mobile-local-mode-changed", load);
    };
  }, []);

  return state;
}
