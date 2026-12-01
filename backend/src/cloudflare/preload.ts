// 必须是 Worker 入口的第一个 import：
// 1) 标记数据库延迟挂载，避免模块加载期访问文件系统；
// 2) 把后端期望的数据目录指向 workerd 虚拟文件系统里唯一可写的 /tmp（仅作临时文件，持久数据在 SQLite Durable Objects）。
(globalThis as Record<symbol, unknown>)[Symbol.for("nowen-note.deferred-runtime-db")] = true;
const env = ((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env) ?? {};
env.ELECTRON_USER_DATA ||= "/tmp/nowen-data";
env.NOWEN_CLOUDFLARE_FREE = "1";
export {};
