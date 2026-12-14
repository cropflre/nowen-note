import { getDb } from "../db/schema";
import { getUserWorkspaceRole, isFeatureEnabled, resolveWorkspaceFeatures } from "../middleware/acl";

export type DiaryAttachmentRecord = {
  id: string;
  userId: string;
  workspaceId: string | null;
  diaryId: string | null;
  mimeType: string;
  path: string;
  kind: string | null;
  filename: string | null;
};

/**
 * 说说附件的读取权限，逐请求复核：个人空间只给本人；工作区里要是成员且说说功能开着，
 * 别人上传的还得已经发布到某条说说上。无权和不存在返回同样结果。
 */
export function findViewableDiaryAttachment(id: string, userId: string): DiaryAttachmentRecord | null {
  if (!id || !userId) return null;
  const row = getDb().prepare(`SELECT a.id,a.userId,a.diaryId,a.mimeType,a.path,a.kind,a.filename,
      CASE WHEN d.id IS NULL THEN a.workspaceId ELSE d.workspaceId END AS workspaceId
    FROM diary_attachments a LEFT JOIN diaries d ON d.id=a.diaryId WHERE a.id=?`).get(id) as DiaryAttachmentRecord | undefined;
  if (!row) return null;
  if (!row.workspaceId) return row.userId === userId ? row : null;
  if (!getUserWorkspaceRole(row.workspaceId, userId) || !isFeatureEnabled(resolveWorkspaceFeatures(row.workspaceId), "diaries")) return null;
  return row.userId === userId || row.diaryId ? row : null;
}
