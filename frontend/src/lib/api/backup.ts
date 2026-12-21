import { request, getToken } from "./client";
import { fetch, getBaseUrl } from "./connection";

export const backupApi = {
  // ============================================================
  // 数据备份（B 系列）
  // ------------------------------------------------------------
  // 备份与 dataFile 区别：
  //   - dataFile 直接吐 raw `.data` SQLite 文件，给"换机器迁库"用；
  //   - backup   产生带 meta.json 的 zip（含附件 / 字体 / 插件 / 上传文件 / 加密 secret），
  //     是\"灾备\"语义，由后端 BackupManager 周期性写到独立卷。
  //
  // 健康指标 (/status) 字段供前端渲染:
  //   degraded                 → 需要红色横幅
  //   consecutiveFailures      → 连续失败次数（≥3 触发 degraded）
  //   hoursSinceLastSuccess    → 距上次成功小时数；超过 2x 间隔会触发 degraded
  //   sameVolume               → 备份目录与数据目录同卷（黄色告警）
  //   backupDirWritable=false  → 红色：根本写不进去
  //   lastFailureReason        → 鼠标 hover 看具体错误
  // ============================================================
  backup: {
    /** 健康指标（B4） */
    status: () =>
      request<{
        lastSuccessAt: string | null;
        lastFailureAt: string | null;
        lastFailureReason: string | null;
        consecutiveFailures: number;
        degraded: boolean;
        autoBackupRunning: boolean;
        autoBackupIntervalHours: number;
        autoBackupMode?: "interval" | "daily";
        autoBackupDailyAt?: string;
        autoBackupTimeZone?: string | null;
        autoBackupServerTimeZone?: string;
        autoBackupKeepCount?: number;
        autoBackupEmailOnSuccess?: boolean;
        autoBackupEmailTo?: string;
        autoBackupNextRunAt?: string | null;
        hoursSinceLastSuccess: number | null;
        backupDir: string;
        dataDir: string;
        sameVolume: boolean;
        backupDirWritable: boolean;
        backupDirFreeBytes: number | null;
      }>("/backups/status"),

    /** 列出所有备份 */
    list: () =>
      request<Array<{
        id: string;
        filename: string;
        size: number;
        type: "full" | "db-only";
        createdAt: string;
        noteCount: number;
        notebookCount: number;
        checksum: string;
        formatVersion: number;
        schemaVersion: number;
        description?: string;
      }>>("/backups"),

    /** 创建一次备份（管理员 + sudo） */
    create: (type: "full" | "db-only" = "db-only", sudoToken?: string, description?: string) =>
      request<{
        id: string;
        filename: string;
        size: number;
      }>("/backups", { method: "POST", body: JSON.stringify({ type, description }), sudoToken }),

    /** 完整备份后台任务：创建请求立即返回，前端通过 get 轮询直到可下载。 */
    fullJobs: {
      start: (sudoToken?: string, description?: string) =>
        request<{
          id: string;
          state: "queued" | "running" | "ready" | "error";
          message: string;
          backup?: { filename: string; size: number };
          downloadToken?: string;
          error?: string;
        }>("/backups/full-jobs", {
          method: "POST",
          body: JSON.stringify({ description }),
          sudoToken,
        }),
      get: (jobId: string) =>
        request<{
          id: string;
          state: "queued" | "running" | "ready" | "error";
          message: string;
          backup?: { filename: string; size: number };
          downloadToken?: string;
          error?: string;
        }>(`/backups/full-jobs/${encodeURIComponent(jobId)}`),
    },

    /**
     * 导入外部备份文件（.bak / .zip）到当前实例的备份仓库（管理员 + sudo）。
     *
     * 典型场景：
     *   - 管理员收到「发送到邮箱」的 .bak 附件，想在别的实例接上；
     *   - 从 U盘 / 异机拷贝 nowen-backup-*.zip 过来。
     *
     * 导入本身不触及现网数据——文件只是被放进 backupDir 并补齐 meta.json。要真
     * 正应用它，管理员还需要在列表里点「恢复」，走 dryRun 预览 + sudo 二次确认
     * 的完整流程，与就地创建的备份完全同构。
     *
     * 约束（违反会返回 400）：
     *   - 扩展名必须是 .bak / .zip；
     *   - .bak 文件头必须是 SQLite；.zip 必须含 meta.json + db.sqlite；
     *   - 单文件 ≤ 500MB（超限请用服务器文件系统拷贝到 backupDir）。
     *
     * 注意：本调用绕过 request() 通用封装，因为 Content-Type 需要让浏览器
     * 自动带上 multipart boundary；错误同样以 Error 抛出（带 code / status）。
     */
    upload: async (
      file: File,
      sudoToken: string,
      description?: string,
    ): Promise<{
      id: string;
      filename: string;
      size: number;
      type: "full" | "db-only";
      createdAt: string;
      noteCount: number;
      notebookCount: number;
      checksum: string;
      formatVersion: number;
      schemaVersion: number;
      description?: string;
    }> => {
      const token = getToken();
      const form = new FormData();
      form.append("file", file);
      if (description) form.append("description", description);
      const res = await fetch(`${getBaseUrl()}/backups/upload`, {
        method: "POST",
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "X-Sudo-Token": sudoToken,
          // 注意：不要手动设 Content-Type，浏览器会自动加 boundary
        },
        body: form,
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        const err = new Error(
          (body?.error as string) || `导入失败: ${res.status}`,
        ) as Error & { code?: string; status?: number };
        err.code = body?.code as string | undefined;
        err.status = res.status;
        throw err;
      }
      return body as Awaited<ReturnType<typeof backupApi.backup.upload>>;
    },

    /**
     * 启停自动备份（管理员 + sudo）
     *
     * 后端把全量配置持久化到 system_settings.backup:auto，重启后由
     * BackupManager.readEffectiveAutoConfig 读取并按需启动。
     *
     * 旧签名 setAuto(enabled, intervalHours, sudoToken) 仍可用——
     * 新增的 mode/dailyAt/keepCount/email* 缺省时由后端走默认值；
     * keepCount 只约束 db-only，full 仅支持用户主动删除。
     */
    setAuto: (
      enabled: boolean,
      intervalHours?: number,
      sudoToken?: string,
      extra?: {
        mode?: "interval" | "daily";
        dailyAt?: string;
        timeZone?: string;
        keepCount?: number;
        emailOnSuccess?: boolean;
        emailTo?: string;
      },
    ) =>
      request<{
        success: true;
        message: string;
        enabled: boolean;
        intervalHours: number;
        mode?: "interval" | "daily";
        dailyAt?: string;
        timeZone?: string;
        keepCount?: number;
        emailOnSuccess?: boolean;
        emailTo?: string;
      }>(
        "/backups/auto",
        {
          method: "POST",
          body: JSON.stringify({ enabled, intervalHours, ...(extra || {}) }),
          sudoToken,
        },
      ),

    /** 删除一份备份（管理员 + sudo） */
    remove: (filename: string, sudoToken?: string) =>
      request<{ success: boolean }>(`/backups/${encodeURIComponent(filename)}`, { method: "DELETE", sudoToken }),

    /**
     * 从备份恢复。
     *
     * **强烈推荐两步走**：
     *   1. dryRun=true（无需 sudoToken）→ 拿到将清空 / 插入 多少行的预览，
     *      在 UI 弹"确认"对话框；
     *   2. dryRun=false（**必须** sudoToken）→ 真正执行；后端会先做安全备份再覆盖。
     *
     * 单步直接 dryRun=false 也能跑，只是 UX 极差（用户没机会看到影响范围）。
     */
    restore: (filename: string, dryRun: boolean, sudoToken?: string) =>
      request<{
        success: boolean;
        error?: string;
        stats?: Record<string, number>;
        dryRun?: {
          tables: { name: string; willClear: number; willInsert: number }[];
          files: { attachments: number; fonts: number; plugins: number };
          schemaVersion: number;
          backupType?: "full" | "db-only" | "legacy";
          attachmentAudit?: {
            metaCount: number | null;
            metaBytes: number | null;
            archiveCount: number;
            stagedCount?: number;
            stagedBytes?: number;
            dbRows: number;
            dbDistinctPaths: number;
            missingDbPaths: string[];
            objectStorageEnabled: boolean;
          };
        };
      }>(`/backups/${encodeURIComponent(filename)}/restore?dryRun=${dryRun ? 1 : 0}`, {
        method: "POST",
        body: JSON.stringify({ dryRun }),
        sudoToken: dryRun ? undefined : sudoToken,
      }),

    /**
     * 当前生效的备份目录 + 数据目录。
     * 用于在配置区显示 "现在备份写到哪 / dataDir 是哪"，让管理员判断是否需要切换。
     */
    getDir: () => request<{ backupDir: string; dataDir: string }>("/backups/dir"),

    /**
     * 切换备份目录。
     *
     * **强烈推荐两步走**：
     *   1. dryRun=true（无需 sudoToken）→ 拿到 ok/reason/sameVolume/freeBytes，
     *      在 UI 提前显示 "同卷警告 / 不可写报错 / 可用空间"；
     *   2. dryRun=false（**必须** sudoToken）→ 真正切换并持久化到 system_settings；
     *      切换后旧目录的备份文件不会被自动迁移（需要的话管理员手动 cp）。
     *
     * 后端约束（违反会返回 400 + reason）：
     *   - 必须绝对路径（reason: "not_absolute"）
     *   - 不能等于 dataDir（"equals_data_dir"）
     *   - 不能位于 dataDir 内部（"inside_data_dir"）
     *   - 必须可创建（"create_failed"）+ 可写（"not_writable"）
     */
    setDir: (dirPath: string, dryRun: boolean, sudoToken?: string) =>
      request<{
        ok: boolean;
        dryRun?: boolean;
        resolved: string;
        sameVolume?: boolean;
        freeBytes?: number | null;
        // 失败时
        reason?: "not_absolute" | "inside_data_dir" | "equals_data_dir" | "create_failed" | "not_writable";
        message?: string;
      }>(`/backups/dir?dryRun=${dryRun ? 1 : 0}`, {
        method: "POST",
        body: JSON.stringify({ path: dirPath, dryRun }),
        sudoToken: dryRun ? undefined : sudoToken,
      }),

    /**
     * 将一份备份作为附件发送到指定邮箱（管理员 + sudo）。
     *
     * 前置条件：
     *   - 必须先在 /api/email/smtp 配好 SMTP 并 enabled=true；
     *   - 附件上限 25 MB，超限后端返回 413 + ATTACHMENT_TOO_LARGE。
     *
     * 附件格式选择（createNew）：
     *   - 不传 / "current"：直接发送 URL 里指定的 filename 备份；
     *   - "full"   ：后端现场生成一份新的 .zip 全量备份再发送（会留在备份列表中）；
     *   - "db-only"：后端现场生成一份新的 .bak 数据库快照再发送（会留在备份列表中）。
     *
     * 这样用户不用手动先"创建 → 再发送"，在一步操作内就能完成
     * "归档 + 投递邮箱"，同时保留可追溯的本地副本。
     *
     * 设计注记：
     *   - note 只是一行可选备注，附加在邮件正文固定模板之后，
     *     不允许前端自定义 subject/html —— 避免把本站当钓鱼跳板；
     *   - 后端会返回 SMTP 末次响应文本（lastResponse），前端可直接 toast 展示，
     *     定位"被服务商拒收"这类问题特别高效；
     *   - 成功响应额外带 filename/generatedNew，让前端知道真正发出去的是哪份备份。
     */
    sendEmail: (
      filename: string,
      to: string,
      sudoToken?: string,
      note?: string,
      createNew?: "current" | "full" | "db-only",
    ) =>
      request<{
        success: boolean;
        lastResponse?: string;
        size?: number;
        filename?: string;
        generatedNew?: boolean;
      }>(`/backups/${encodeURIComponent(filename)}/send-email`, {
        method: "POST",
        body: JSON.stringify({ to, note, createNew }),
        sudoToken,
      }),
  },
};
