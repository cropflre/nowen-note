import { Worker } from "worker_threads";

// quick_check 会同步扫描整个数据库，大库可能耗时数十秒，因此放到只读连接的工作线程，避免卡住其他请求。
// 内联脚本同时兼容 tsx、tsc 和单文件打包（与 heif-preview 相同）。
const CHECK_SCRIPT = `
const { parentPort, workerData } = require("worker_threads");
const Database = require(workerData.databaseModule);
const db = new Database(workerData.dbPath, { readonly: true, fileMustExist: true });
try {
  const usesVec = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND sql LIKE '%USING vec0%' LIMIT 1").get();
  if (usesVec) require(workerData.vecModule).load(db);
  parentPort.postMessage(db.pragma("quick_check(1)", { simple: true }) === "ok" ? "ok" : "corrupt");
} finally {
  db.close();
}
`;

export type DatabaseCheckResult = "ok" | "corrupt" | "failed" | "timeout";

/** 只返回固定枚举：SQLite 的原始报错可能带有路径或表内容线索，不外发。 */
export function checkDatabase(dbPath: string, timeoutMs = 5 * 60_000): Promise<DatabaseCheckResult> {
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(CHECK_SCRIPT, {
        eval: true,
        workerData: {
          dbPath,
          databaseModule: require.resolve("better-sqlite3"),
          vecModule: require.resolve("sqlite-vec"),
        },
        execArgv: [],
      });
    } catch {
      resolve("failed");
      return;
    }
    const finish = (result: DatabaseCheckResult) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    worker.once("message", (result: DatabaseCheckResult) => finish(result));
    worker.once("error", (error: Error & { code?: string }) => {
      finish(error.code === "SQLITE_CORRUPT" || error.code === "SQLITE_NOTADB" ? "corrupt" : "failed");
    });
    worker.once("exit", () => finish("failed"));
  });
}
