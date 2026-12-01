// Workers 中不存在 better-sqlite3；任何直接构造都应显式失败。
export default class Database {
  constructor() { throw new Error("Workers 中不能直接打开 better-sqlite3，请使用 DoDatabase"); }
}
