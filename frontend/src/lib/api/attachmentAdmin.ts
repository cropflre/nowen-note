import type { AttachmentStorageDriver } from "@/types";
import { request, getToken } from "./client";
import { fetch, getBaseUrl } from "./connection";

export const attachmentAdminApi = {
  // ============================================================
  // 附件孤儿扫描（A2 配套）
  // ------------------------------------------------------------
  // 与 dataFile.cleanupOrphans 不同：
  //   - cleanupOrphans 是\"扫 + 删\"一步走（普通用户也能调，作用域是自己）
  //   - scanOrphans 是\"只扫不删\"的预览，仅管理员，可在删除前展示\"将释放 X MB\"
  // ============================================================
  attachmentsAdmin: {
    getStorageStatus: () =>
      request<{
        storage: {
          driver: AttachmentStorageDriver;
          localDir: string;
          bucket?: string;
          endpoint?: string;
          customDomain?: string;
          prefix?: string;
          migrationCommand?: string;
        };
        db: {
          rows: number;
          bytes: number;
          attachments: { count: number; bytes: number };
          diaryAttachments: { count: number; bytes: number };
          taskAttachments: { count: number; bytes: number };
        };
        local: { dir: string; files: number; bytes: number };
        migrationCommand?: string | null;
        checkedAt: string;
      }>("/attachments/_storage/status"),

    getStorageConfig: () =>
      request<{
        enabled: boolean;
        directDownload: boolean;
        directPreview: boolean;
        customDomain: string;
        customDomainPublic: boolean;
        endpoint: string;
        region: string;
        bucket: string;
        accessKeyId: string;
        prefix: string;
        secretAccessKeySet: boolean;
        source: "settings" | "env" | "default";
        updatedAt: string | null;
      }>("/attachments/_storage/config"),

    putStorageConfig: (
      input: {
        enabled: boolean;
        directDownload?: boolean;
        directPreview?: boolean;
        customDomain?: string;
        customDomainPublic?: boolean;
        endpoint: string;
        region?: string;
        bucket: string;
        accessKeyId: string;
        secretAccessKey?: string;
        prefix?: string;
      },
      sudoToken?: string,
    ) =>
      request<{
        enabled: boolean;
        directDownload: boolean;
        directPreview: boolean;
        customDomain: string;
        customDomainPublic: boolean;
        endpoint: string;
        region: string;
        bucket: string;
        accessKeyId: string;
        prefix: string;
        secretAccessKeySet: boolean;
        source: "settings" | "env" | "default";
        updatedAt: string | null;
      }>("/attachments/_storage/config", { method: "PUT", body: JSON.stringify(input), sudoToken }),

    deleteStorageConfig: (sudoToken?: string) =>
      request<{
        enabled: boolean;
        directDownload: boolean;
        directPreview: boolean;
        customDomain: string;
        customDomainPublic: boolean;
        endpoint: string;
        region: string;
        bucket: string;
        accessKeyId: string;
        prefix: string;
        secretAccessKeySet: boolean;
        source: "settings" | "env" | "default";
        updatedAt: string | null;
      }>("/attachments/_storage/config", { method: "DELETE", sudoToken }),

    testStorageConfig: (sudoToken?: string) =>
      request<{ ok: boolean; error?: string }>("/attachments/_storage/test", { method: "POST", sudoToken }),

    checkRemoteStorage: (limit = 50) =>
      request<{
        ok: boolean;
        skipped: boolean;
        reason?: string;
        storage: {
          driver: AttachmentStorageDriver;
          localDir: string;
          bucket?: string;
          endpoint?: string;
          customDomain?: string;
          prefix?: string;
          migrationCommand?: string;
        };
        total: number;
        limit: number;
        checked: number;
        exists: number;
        missing: Array<{ path: string; size: number; refs: number; status?: number }>;
        errors: Array<{ path: string; size: number; refs: number; status?: number; error: string }>;
        checkedAt: string;
      }>(`/attachments/_storage/remote-check?limit=${encodeURIComponent(limit)}`),

    /** GET /api/attachments/_orphans/scan — 仅扫描，不删除 */
    scanOrphans: (graceHours = 24) =>
      request<{
        dbOrphans: Array<{ filename: string; bytes: number }>;
        contentOrphans: Array<{ id: string; filename: string; bytes: number; noteId: string; createdAt: string }>;
        reclaimableBytes: number;
        totalAttachmentBytes: number;
        graceHours: number;
      }>(`/attachments/_orphans/scan?graceHours=${encodeURIComponent(graceHours)}`),

    /** GET /api/attachments/_health/report — 附件健康检查：裂图/悬空引用/共享物理文件 */
    scanHealth: (graceHours = 24) =>
      request<{
        ok: boolean;
        totalAttachments: number;
        totalPhysicalFiles: number;
        totalAttachmentBytes: number;
        missingPhysicalFiles: Array<{
          id: string;
          noteId: string;
          noteTitle?: string;
          filename: string;
          path: string;
          mimeType?: string;
          size: number;
          createdAt: string;
          referencedBy: number;
        }>;
        danglingReferences: Array<{
          attachmentId: string;
          noteId: string;
          noteTitle?: string;
          isTrashed?: boolean;
        }>;
        sharedPhysicalFiles: Array<{
          path: string;
          count: number;
          bytes: number;
          attachmentIds: string[];
        }>;
        orphans: {
          dbOrphans: Array<{ filename: string; bytes: number }>;
          contentOrphans: Array<{ id: string; filename: string; bytes: number; noteId: string; createdAt: string }>;
          reclaimableBytes: number;
          totalAttachmentBytes: number;
          graceHours: number;
        };
        checkedAt: string;
      }>(`/attachments/_health/report?graceHours=${encodeURIComponent(graceHours)}`),

    /** POST /api/attachments/_repair/missing/:id/upload — 上传替代文件修复缺失物理文件 */
    uploadMissingReplacement: async (id: string, file: File, sudoToken: string, opts?: { force?: boolean }) => {
      const token = getToken();
      const form = new FormData();
      form.append("file", file);
      if (opts?.force) form.append("force", "1");
      const res = await fetch(`${getBaseUrl()}/attachments/_repair/missing/${encodeURIComponent(id)}/upload`, {
        method: "POST",
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "X-Sudo-Token": sudoToken,
        },
        body: form,
      });
      const body = (await res.json().catch(() => ({}))) as any;
      if (!res.ok) {
        const err = new Error(body?.error || `修复失败: ${res.status}`) as Error & { code?: string; status?: number };
        err.code = body?.code;
        err.status = res.status;
        throw err;
      }
      return body as {
        success: true;
        repairedRows: number;
        path: string;
        size: number;
        hash: string;
        health: any;
      };
    },

    /** POST /api/attachments/_repair/dangling/remove — 移除正文中的悬空附件引用 */
    removeDanglingReferences: (body: { attachmentIds: string[]; noteIds?: string[] }, sudoToken: string) =>
      request<{
        success: true;
        notesUpdated: number;
        referencesRemoved: number;
        changed: Array<{ noteId: string; removed: number }>;
        health: any;
      }>("/attachments/_repair/dangling/remove", {
        method: "POST",
        body: JSON.stringify(body),
        sudoToken,
      }),
  },
};
