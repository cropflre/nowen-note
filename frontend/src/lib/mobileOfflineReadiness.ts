import type { NativeDatabase } from './nativeDatabase';
import type { NativeAttachmentStore } from './nativeAttachmentStore';
import type { OfflineReadiness } from './syncLocalApi';
import { nativeTreeSubscriptionKey, NATIVE_TREE_ENTITY_SET } from './nativeKnowledgeTreeSync';

export const offlineBaselineKey = (profileId: string, scopeKey = 'personal') => `offlineBaseline:${profileId}:${scopeKey}`;
const BATCH = 16;
/** 本次启动内已经读过并核对的文件，按编号、大小、哈希和路径记住，不再读第二次。 */
const sessions = new WeakMap<NativeDatabase, { verified: Set<string>; checking: Set<string>; unreadable: Set<string> }>();

export async function readMobileOfflineReadiness(db: NativeDatabase, store: NativeAttachmentStore, profileId: string, userId: string): Promise<OfflineReadiness> {
  const meta = await db.query<{key: string; value: string}>('SELECT key,value FROM native_runtime_meta WHERE key IN (?,?)', [offlineBaselineKey(profileId), nativeTreeSubscriptionKey(profileId)]);
  const baseline = meta.find(row => row.key === offlineBaselineKey(profileId));
  const supported = meta.some(row => row.key === nativeTreeSubscriptionKey(profileId) && row.value === NATIVE_TREE_ENTITY_SET);
  const state = (await db.query<{lastSequence: number; lastSyncAt: string | null}>("SELECT lastSequence,lastSyncAt FROM sync_state WHERE profileId=? AND scopeKey='personal'", [profileId]))[0];
  const rows = await db.query<{id: string; size: number; hash: string | null; available: number; transferStatus: string; transferError: string | null; localPath: string | null}>(`SELECT a.id,a.size,a.hash,a.available,a.transferStatus,a.transferError,a.localPath FROM attachments a JOIN notes n ON n.scopeKey=a.scopeKey AND n.id=a.noteId
    WHERE a.scopeKey='personal' AND a.userId=? AND n.isTrashed=0 ORDER BY a.id`, [userId]);
  const session = sessions.get(db) ?? { verified: new Set<string>(), checking: new Set<string>(), unreadable: new Set<string>() };
  sessions.set(db, session);
  const keyOf = (row: typeof rows[number]) => JSON.stringify([row.id, row.size, row.hash, row.localPath]);
  const unverified = rows.filter(row => row.available === 1 && !session.verified.has(keyOf(row)));
  // 读取出错的排到后面，不让它们挡住其他文件。
  const batch = unverified.filter(row => !session.checking.has(keyOf(row)))
    .sort((a, b) => Number(session.unreadable.has(keyOf(a))) - Number(session.unreadable.has(keyOf(b)))).slice(0, BATCH);
  for (const row of batch) session.checking.add(keyOf(row));
  for (const row of batch) {
    const key = keyOf(row);
    try {
      const file = await store.stat(row.id);
      if (file && file.size === row.size && (!row.hash || file.sha256 === row.hash.replace(/^sha256:/, ''))) session.verified.add(key);
      else {
        row.available = 0;
        // 服务器已经有的才重新下载；还没传上去的没有别处可取，如实记为文件丢失。
        const onServer = ['uploaded', 'ready', 'remote'].includes(row.transferStatus);
        const status = onServer ? 'pending_download' : 'failed', error = onServer ? null : 'LOCAL_FILE_MISSING';
        await db.run("UPDATE attachments SET available=0,transferStatus=?,transferError=? WHERE scopeKey='personal' AND id=? AND transferStatus=?", [status, error, row.id, row.transferStatus]);
        row.transferStatus = status; row.transferError = error;
      }
      session.unreadable.delete(key);
    } catch { session.unreadable.add(key); /* 读文件出错不代表文件丢失：不改数据库，也不算校验通过。 */ }
    finally { session.checking.delete(key); }
  }
  const missingFiles = rows.filter(row => row.transferStatus === 'failed' && row.transferError === 'LOCAL_FILE_MISSING').length;
  const failedDownloads = rows.filter(row => !row.available && row.transferStatus === 'failed').length - missingFiles;
  const pendingDownloads = rows.filter(row => !row.available && row.transferStatus !== 'failed').length;
  const available = rows.filter(row => row.available === 1 && session.verified.has(keyOf(row))).length;
  const verificationPending = rows.some(row => row.available === 1 && !session.verified.has(keyOf(row)));
  return {
    supported, scopeKey: 'personal', contentState: baseline ? 'ready' : 'downloading',
    verifiedSequence: baseline ? state?.lastSequence ?? Number(baseline.value) : null,
    verifiedAt: state?.lastSyncAt ?? null,
    attachments: { total: rows.length, available, pendingDownloads, failedDownloads, missingFiles },
    verificationPending,
    fullyAvailable: supported && !!baseline && !verificationPending && available === rows.length,
  };
}
