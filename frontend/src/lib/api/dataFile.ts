import { request } from "./client";
import { fetch, getBaseUrl } from "./connection";

export const dataFileApi = {
  // ========== 数据库文件（.data）导出 / 导入 / 占用统计 ==========
  //
  // - getDataFileInfo  所有登录用户可见；普通用户看自己数据量，管理员额外拿到整库文件大小/data 目录占用
  // - exportDataFile   管理员下载当前 `.data` 文件（SQLite 在线快照）
  // - importDataFile   管理员上传 `.data` 文件覆盖当前库（需 sudo + 重启后端）
  dataFile: {
    getInfo: () =>
      request<{
        dbFile: { path?: string; main: number; wal: number; shm: number; total: number };
        user: {
          notes: { count: number; bytes: number };
          attachments: { count: number; bytes: number };
          notebookCount: number;
          totalBytes: number;
        };
        system: {
          noteCount: number;
          userCount: number;
          notebookCount: number;
          dataDirBytes?: number;
          dataDirPath?: string;
        };
      }>("/data-file/info"),

    /**
     * 下载当前数据库文件。用浏览器原生下载流程：
     *   - fetch 返回 Blob（带 Content-Disposition filename）
     *   - 生成 ObjectURL → <a download> → click → revoke
     * 不走 request()，因为 request 只处理 JSON。
     */
    downloadExport: async () => {
      const token = localStorage.getItem("nowen-token");
      const res = await fetch(`${getBaseUrl()}/data-file/export`, {
        method: "GET",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`导出失败: ${res.status} ${errText}`);
      }
      // 从 Content-Disposition 里提取 filename
      const cd = res.headers.get("Content-Disposition") || "";
      const m = cd.match(/filename="?([^";]+)"?/);
      const fallbackTs = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const filename = m?.[1] || `nowen-note-${fallbackTs}.data`;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return { filename, size: blob.size };
    },

    /**
     * 上传 `.data` 文件替换当前库。
     * 需要 sudoToken（通过 withSudo 或 requestSudoToken 获取）。
     * 成功后 requireRestart=true —— 调用方必须明确提示用户重启后端。
     */
    uploadImport: async (file: File, sudoToken: string) => {
      const token = localStorage.getItem("nowen-token");
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`${getBaseUrl()}/data-file/import`, {
        method: "POST",
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "X-Sudo-Token": sudoToken,
          // 注意：不要手动设 Content-Type，浏览器会自动加 boundary
        },
        body: form,
      });
      const body = (await res.json().catch(() => ({}))) as any;
      if (!res.ok) {
        const err = new Error(body?.error || `导入失败: ${res.status}`) as Error & { code?: string; status?: number };
        err.code = body?.code;
        err.status = res.status;
        throw err;
      }
      return body as { success: true; requireRestart: boolean; message: string; size: number; preImportBackup: string };
    },

    /**
     * 清理孤儿附件：
     *   - DB 孤儿：attachments 行对应 note 不存在
     *   - 内容孤儿：note 还在，但 notes.content 里不再引用该附件（解决"清理
     *     完文件管理里还能看到孤立图片"的问题）。有 24h 宽限期避免误杀新上传。
     *   - 磁盘孤儿：磁盘上有文件但 DB 无登记（仅管理员）
     *
     * @param dryRun 仅返回"将要清理"的统计，不真动磁盘/DB。
     *               前端用来显示"可回收 X MB / 共 N 项"的徽标。
     */
    cleanupOrphans: (opts: { dryRun: true; graceHours?: number } | { dryRun: false; graceHours?: number; revision: string }) => {
      const qs = new URLSearchParams();
      if (opts?.dryRun) qs.set("dryRun", "1");
      if (typeof opts?.graceHours === "number") qs.set("graceHours", String(opts.graceHours));
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return request<{
        success: true;
        revision: string;
        dryRun: boolean;
        graceHours: number;
        // DB 孤儿
        dbOrphansRemoved: number;
        dbOrphanFilesRemoved: number;
        dbOrphanBytes: number;
        // 内容孤儿（本次新增）
        contentOrphansRemoved: number;
        contentOrphanFilesRemoved: number;
        contentOrphanBytes: number;
        // 磁盘孤儿
        diskOrphansRemoved: number;
        diskOrphanBytes: number;
        diskScanSkipped: boolean;
        // 汇总
        totalFreedBytes: number;
        totalRemovedItems: number;
      }>(`/data-file/cleanup-orphans${suffix}`, {
        method: "POST",
        body: opts.dryRun ? undefined : JSON.stringify({ revision: opts.revision }),
      });
    },

    /**
     * 压缩 SQLite 数据库（VACUUM）——真正把删除后的空闲 page 释放回磁盘。
     * 仅管理员可执行。
     */
    vacuum: () =>
      request<{
        success: true;
        before: { main: number; wal: number; shm: number; total: number };
        after: { main: number; wal: number; shm: number; total: number };
        freed: number;
      }>("/data-file/vacuum", { method: "POST" }),
  },
};
