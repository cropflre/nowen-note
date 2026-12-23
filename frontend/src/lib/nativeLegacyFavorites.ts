import type { NativeDatabase } from "./nativeDatabase";
import type { NativeLocalRepository } from "./nativeLocalRepository";

/**
 * 旧版手机把收藏记在 notes.isFavorite，现在以 favorites 表为准。
 * 这一列也可能是服务端很久以前的旧值，所以账号空间不能直接合并，要由用户决定。
 */
const LEGACY_FAVORITES_KEY = "legacyFavorites:v1";

type Item = [scopeKey: string, noteId: string];

async function readItems(db: NativeDatabase): Promise<Item[]> {
  const row = (await db.query<{ value: string }>("SELECT value FROM native_runtime_meta WHERE key=?", [LEGACY_FAVORITES_KEY]))[0];
  return row ? JSON.parse(row.value) as Item[] : [];
}

const writeItems = (db: NativeDatabase, items: Item[]) => db.run(
  `INSERT INTO native_runtime_meta (key,value,updatedAt) VALUES (?,?,?)
   ON CONFLICT(key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt`,
  [LEGACY_FAVORITES_KEY, JSON.stringify(items), new Date().toISOString()],
);

/** 升级后首次打开时执行一次，账号空间必须在第一次拉取之前：旧列会被服务端的旧值覆盖。 */
export async function prepareLegacyFavorites(db: NativeDatabase, options: { userId: string; deviceOnly: boolean }): Promise<void> {
  await db.transaction(async (tx) => {
    if ((await tx.query("SELECT 1 FROM native_runtime_meta WHERE key=?", [LEGACY_FAVORITES_KEY])).length) return;
    if (options.deviceOnly) {
      await tx.run(`INSERT OR IGNORE INTO favorites (scopeKey,workspaceId,userId,noteId,createdAt)
        SELECT scopeKey,workspaceId,?,id,updatedAt FROM notes WHERE isFavorite=1`, [options.userId]);
      await writeItems(tx, []);
      return;
    }
    // 旧版会把收藏记成冲突；收藏没有内容可比较，以本机待推送的操作为准。
    await tx.run("UPDATE sync_conflicts SET status='resolved',resolvedAt=? WHERE entityType='favorite' AND status='unresolved'", [new Date().toISOString()]);
    const rows = await tx.query<{ scopeKey: string; id: string }>(`SELECT n.scopeKey,n.id FROM notes n WHERE n.isFavorite=1 AND n.isTrashed=0
      AND NOT EXISTS (SELECT 1 FROM favorites f WHERE f.scopeKey=n.scopeKey AND f.userId=? AND f.noteId=n.id)`, [options.userId]);
    await writeItems(tx, rows.map((row) => [row.scopeKey, row.id]));
  });
}

/** 还没决定、笔记也还在的旧收藏。已经收藏的和回收站里的不算。 */
export async function listLegacyFavoriteIds(db: NativeDatabase, userId: string, scopeKey: string): Promise<string[]> {
  const ids = (await readItems(db)).filter((item) => item[0] === scopeKey).map((item) => item[1]);
  if (!ids.length) return [];
  return (await db.query<{ id: string }>(`SELECT n.id FROM notes n WHERE n.scopeKey=? AND n.isTrashed=0 AND n.id IN (SELECT value FROM json_each(?))
    AND NOT EXISTS (SELECT 1 FROM favorites f WHERE f.scopeKey=n.scopeKey AND f.userId=? AND f.noteId=n.id)
    ORDER BY n.updatedAt DESC`, [scopeKey, JSON.stringify(ids), userId])).map((row) => row.id);
}

/** 逐篇处理，收藏和划掉名单在同一事务里：中途被强制结束，重新打开后接着剩下的继续。 */
export async function decideLegacyFavorites(
  db: NativeDatabase, repository: NativeLocalRepository, scopeKey: string, noteIds: string[], add: boolean,
): Promise<void> {
  if (add) for (const id of noteIds) await repository.notes.update(id, { isFavorite: 1 });
  else await db.transaction((tx) => forgetLegacyFavorites(tx, scopeKey, noteIds));
}

/** 用户已经对这些笔记的收藏做过决定，不再提示。 */
export async function forgetLegacyFavorites(tx: NativeDatabase, scopeKey: string, noteIds: string[]): Promise<void> {
  const items = await readItems(tx);
  const decided = new Set(noteIds);
  const rest = items.filter((item) => item[0] !== scopeKey || !decided.has(item[1]));
  if (rest.length !== items.length) await writeItems(tx, rest);
}
