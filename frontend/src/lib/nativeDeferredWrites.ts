import type { NativeDatabase } from "./nativeDatabase";

/**
 * 写一条不需要结果的语句。在事务里会先攒着，下一次读取、需要结果的写入或提交之前一起发给原生层：
 * 执行顺序和逐条写一样，任何一条失败仍回滚整个事务。
 * 手机上每次原生调用都要等界面线程，画动画时一次要几十毫秒，几千行逐条写就是几分钟。
 */
export async function deferRun(db: NativeDatabase, sql: string, values: unknown[] = []): Promise<void> {
  if (db.defer) await db.defer(sql, values);
  else await db.run(sql, values);
}
