import { request } from "./client";

export const emailApi = {
  // ============================================================
  // 邮件服务（SMTP）配置 —— 管理员专属
  // ------------------------------------------------------------
  // 配套 backup.sendEmail 使用：先 GET 拉现状、PUT 写入、POST /test 验证。
  // 所有接口都走 requireAdmin，非管理员会直接收到 403，前端应根据 /api/me
  // 的 role 字段提前隐藏入口以避免无意义的 403。
  // ============================================================
  email: {
    /** 读取当前 SMTP 配置（密码永远不返回明文，只给 hasPassword 标记） */
    getSmtp: () =>
      request<{
        enabled: boolean;
        host: string;
        port: number;
        secure: boolean;
        username: string;
        fromName: string;
        fromEmail: string;
        hasPassword: boolean;
        updatedAt: string | null;
      }>("/email/smtp"),

    /**
     * 写入 SMTP 配置（管理员 + sudo）。
     *
     * password 字段：
     *   - undefined：保持旧密码不变（用于"只改 host/port" 场景）
     *   - ""       ：显式清空旧密码
     *   - 非空串    ：覆盖为新密码（后端 AES-GCM 加密后落库）
     */
    putSmtp: (
      input: {
        enabled: boolean;
        host: string;
        port: number;
        secure: boolean;
        username: string;
        password?: string;
        fromName: string;
        fromEmail: string;
      },
      sudoToken?: string,
    ) =>
      request<{
        enabled: boolean;
        host: string;
        port: number;
        secure: boolean;
        username: string;
        fromName: string;
        fromEmail: string;
        hasPassword: boolean;
        updatedAt: string | null;
      }>("/email/smtp", { method: "PUT", body: JSON.stringify(input), sudoToken }),

    /** 发送测试邮件，返回 success + SMTP 末次响应 */
    testSmtp: (to: string, sudoToken?: string) =>
      request<{ success: boolean; lastResponse?: string; error?: string }>(
        "/email/smtp/test",
        { method: "POST", body: JSON.stringify({ to }), sudoToken },
      ),
  },
};
