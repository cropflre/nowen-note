import { timingSafeEqual } from "node:crypto";
import type { Context } from "hono";

/**
 * 运行环境判断的唯一来源：当前进程是不是桌面外壳启动的内嵌后端。
 *
 * 依据是外壳启动后端时传入的本机密钥（随机 32 字节，存在用户数据目录，权限 0600）。
 * Docker、NAS、独立 Node 和 Cloudflare 部署没有它，一律按服务器处理。
 *
 * 不能用作依据：
 * - ELECTRON_USER_DATA：脚本、测试和 Cloudflare 都把它当数据目录用；
 * - 请求头、账号名、来源地址：由请求方控制。
 */
export function isDesktopRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.ELECTRON_LOCAL_ACCOUNT_SECRET?.length ?? 0) >= 16 && env.NOWEN_CLOUDFLARE_FREE !== "1";
}

/** 请求来自桌面主进程：只有它知道本机密钥。 */
export function verifyDesktopLocalSecret(c: Context): boolean {
  if (!isDesktopRuntime()) return false;
  const expected = Buffer.from(process.env.ELECTRON_LOCAL_ACCOUNT_SECRET!, "utf8");
  const received = Buffer.from(c.req.header("X-Nowen-Desktop-Secret") || "", "utf8");
  return expected.length === received.length && timingSafeEqual(expected, received);
}

const FORWARDING_HEADERS = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-real-ip"];

/**
 * 请求从这台电脑直连桌面内嵌后端。
 *
 * 内嵌后端同时监听局域网，登录令牌不能证明请求来自本机，所以还要看连接的来源地址。
 * 校验 Host 用来挡住 DNS 重绑定；带转发头说明经过了代理，来源地址不再可信。
 * 进程内的请求（插件、内嵌 MCP）没有网络连接，同样不算。
 */
export function isLocalDesktopRequest(c: Context): boolean {
  if (!isDesktopRuntime()) return false;
  const socket = c.env?.incoming?.socket;
  return Boolean(socket)
    && ["127.0.0.1", "::ffff:127.0.0.1"].includes(socket.remoteAddress)
    && c.req.header("host") === `127.0.0.1:${socket.localPort}`
    && !FORWARDING_HEADERS.some((name) => c.req.header(name));
}
