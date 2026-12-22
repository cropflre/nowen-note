import { useState } from "react";

import FolderPasswordDialog from "@/components/FolderPasswordDialog";
import { rememberUnlockedFolder } from "@/lib/knowledgeTreePassword";

interface LockedFolder {
  id: string;
  title: string;
}

export const SHARE_UNLOCK_HINT = "解锁后会继续刚才的操作。访客打开链接不需要这个密码。";

/**
 * 操作因目录没解锁被服务端拒绝时，就地要目录密码，解锁后接着做。
 * 用户取消，或看不到那个上级目录（服务端不返回 folder）时，照常抛出原来的错误。
 */
export function useFolderUnlock(unlockHint: string) {
  const [pending, setPending] = useState<{ folder: LockedFolder; finish: (unlocked: boolean) => void } | null>(null);

  const withFolderUnlock = async <T,>(action: () => Promise<T>): Promise<T> => {
    for (;;) {
      try {
        return await action();
      } catch (error) {
        const { code, payload } = error as { code?: string; payload?: { folder?: LockedFolder } };
        const folder = code === "FOLDER_UNLOCK_REQUIRED" ? payload?.folder : undefined;
        if (!folder || !(await new Promise<boolean>((finish) => setPending({ folder, finish })))) throw error;
      }
    }
  };

  const folderUnlockDialog = pending && (
    <FolderPasswordDialog
      node={{ ...pending.folder, isPasswordProtected: 1 }}
      mode="unlock"
      unlockHint={unlockHint}
      onClose={() => {
        setPending(null);
        pending.finish(false);
      }}
      onUnlocked={(nodeId, unlockToken) => {
        rememberUnlockedFolder(nodeId, unlockToken);
        pending.finish(true);
      }}
      onChanged={() => {}}
    />
  );

  return { withFolderUnlock, folderUnlockDialog };
}
