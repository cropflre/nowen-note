import { Hono } from "hono";

/** 导入后，当前测试进程就是桌面内嵌后端：桌面外壳启动它时会传入本机密钥。 */
process.env.ELECTRON_LOCAL_ACCOUNT_SECRET = "desktop-runtime-fixture-secret";

const PORT = 3001;

/** 挂载本机同步管理路由，并让每个请求都像是这台电脑上的桌面窗口发出的。 */
export function mountDesktopSync(routes: Hono): Hono {
  const app = new Hono().route("/api/sync/local", routes);
  const request = app.request.bind(app);
  app.request = (input, init) => request(
    input,
    { ...init, headers: { host: `127.0.0.1:${PORT}`, ...init?.headers as Record<string, string> } },
    { incoming: { socket: { remoteAddress: "127.0.0.1", localPort: PORT } } },
  );
  return app;
}
