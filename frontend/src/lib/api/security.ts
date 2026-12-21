import { storeAuthTokens } from "@/lib/authSession";
import { request } from "./client";

export const securityApi = {
  // Security
  // 注意：后端在修改密码成功后会 bump tokenVersion，让其它端旧 token 立即失效，
  //      同时下发一张新 token 给当前请求方。前端必须把新 token 写回 localStorage，
  //      否则当前 tab 的下次请求会被当成"旧 token"拒绝。
  updateSecurity: async (data: {
    currentPassword: string;
    newUsername?: string;
    newPassword?: string;
    newEmail?: string | null;
    newDisplayName?: string | null;
  }) => {
    const res = await request<{ success: boolean; message: string; token?: string; refreshToken?: string }>(
      "/auth/change-password",
      { method: "POST", body: JSON.stringify(data) },
    );
    if (res.token) {
      storeAuthTokens({ token: res.token, refreshToken: res.refreshToken ?? null });
    }
    return res;
  },
  factoryReset: async (confirmText: string, sudoToken?: string) => {
    // factory-reset 同样会 bump tokenVersion 并下发新 token，必须更新本地存储，
    // 否则管理员当前 tab 会立刻收到 401 被踢下线。
    const res = await request<{ success: boolean; message: string; token?: string; refreshToken?: string; mustChangePassword?: boolean }>(
      "/auth/factory-reset",
      { method: "POST", body: JSON.stringify({ confirmText }), sudoToken },
    );
    if (res.token) {
      storeAuthTokens({ token: res.token, refreshToken: res.refreshToken ?? null });
    }
    return res;
  },

  /**
   * H2: 用当前密码换取短期 sudo token（有效期后端控制，目前 5 分钟）。
   * UI 层在触发敏感操作前先调用它；抛错时通常是密码错误或 429 限流。
   */
  requestSudoToken: (password: string) =>
    request<{ sudoToken: string; expiresIn: number }>("/auth/sudo", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),

  // ========== Phase 6: 2FA（TOTP）==========
  //
  // 前端 UI 流程：
  //   1. setup → 拿到 otpauthUri，显示二维码（或纯密钥）；
  //   2. 用户扫码后输入 6 位码 → activate，拿到 recoveryCodes（明文仅此一次）；
  //   3. disable 需要 sudoToken + 当前 6 位码（或 recovery code）；
  //   4. 登录第二步：LoginPage 拿着 ticket+code 走 /auth/2fa/verify（见 LoginPage）。

  getTwoFactorStatus: () =>
    request<{ enabled: boolean; enabledAt: string | null; recoveryCodesRemaining: number }>(
      "/auth/2fa/status",
    ),
  /** 生成 pending secret，返回 otpauth URI 和一张 5 分钟有效的 pending 令牌 */
  setupTwoFactor: () =>
    request<{ secret: string; otpauthUri: string; pending: string }>("/auth/2fa/setup", {
      method: "POST",
    }),
  /** 提交 pending 和扫码得到的 6 位 TOTP，启用 2FA 并返回明文恢复码 */
  activateTwoFactor: (pending: string, code: string) =>
    request<{ success: boolean; recoveryCodes: string[] }>("/auth/2fa/activate", {
      method: "POST",
      body: JSON.stringify({ pending, code }),
    }),
  /** 关闭 2FA（需 sudo + 当前 6 位码或恢复码） */
  disableTwoFactor: (code: string, sudoToken?: string) =>
    request<{ success: boolean }>("/auth/2fa/disable", {
      method: "POST",
      body: JSON.stringify({ code }),
      sudoToken,
    }),
  /** 重新生成恢复码（作废旧的，需 sudo） */
  regenerateRecoveryCodes: (sudoToken?: string) =>
    request<{ recoveryCodes: string[] }>("/auth/2fa/regenerate-recovery-codes", {
      method: "POST",
      sudoToken,
    }),

  // ========== Phase 6: 会话管理 ==========
  //
  // 展示当前用户所有活跃 session（包含自己当前的 current=true）；支持单个吊销、
  // 批量下线其他端。吊销仅更新 user_sessions.revokedAt，不会 bump tokenVersion，
  // 因此不会误踢其他还在线的设备。

  listSessions: () =>
    request<{
      sessions: Array<{
        id: string;
        createdAt: string;
        lastSeenAt: string;
        expiresAt: string | null;
        ip: string;
        userAgent: string;
        deviceLabel: string | null;
        current: boolean;
      }>;
      currentSessionId: string | null;
    }>("/auth/sessions"),
  revokeSession: (id: string) =>
    request<{ success: boolean }>(`/auth/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  /** 一键下线其他端（默认保留当前 session；keepCurrent=false 则全部下线）*/
  revokeOtherSessions: (keepCurrent = true) =>
    request<{ success: boolean; revoked: number }>(
      `/auth/sessions${keepCurrent ? "" : "?keepCurrent=0"}`,
      { method: "DELETE" },
    ),

  /**
   * 登出：通知后端把当前 session 的 revokedAt 置非 NULL，防止被踢下线后 token 被复用。
   * 无论成功失败都不应阻塞前端清 token 的流程，因此使用方直接忽略异常即可。
   */
  logout: () =>
    request<{ success: boolean }>("/auth/logout", { method: "POST" }).catch(() => ({ success: false })),
};
