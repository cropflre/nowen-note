import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAttachmentTransferQueue, resetAttachmentTransferStateForTests } from '../mobileAttachmentTransfer';
vi.mock('../authSession', () => ({ getAccessToken: () => 'token', fetchWithAuthRefresh: (...args: Parameters<typeof fetch>) => fetch(...args) }));
afterEach(() => { vi.unstubAllGlobals(); resetAttachmentTransferStateForTests(); });

describe('offline attachment recovery', () => {
  it('DCC-003: retries a failed remote download with GET after engine recreation', async () => {
    const row = { id: 'a1', mimeType: 'image/png', size: 3, hash: null, transferStatus: 'pending_download', transferError: null as unknown, scopeKey: 'personal', available: 0, localPath: null };
    const db = {
      query: vi.fn(async (sql: string) => sql.includes("'pending_download'") && row.transferStatus !== 'ready' ? [row] : []),
      run: vi.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes("transferStatus='pending_download'")) { row.transferStatus = 'pending_download'; row.transferError = params[0]; }
        if (sql.includes("transferStatus='ready'")) { row.transferStatus = 'ready'; row.available = 1; }
        return { changes: 1 };
      }),
    };
    const attachments = { exists: vi.fn(async () => false), save: vi.fn(async () => ({ path: 'local/a1', sha256: 'hash', size: 3 })), read: vi.fn(async () => { throw new Error('no local file'); }) };
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(new Response('png'));
    vi.stubGlobal('fetch', fetchImpl);
    const options = { db: db as never, attachments: attachments as never, serverUrl: 'https://nas.test', token: 'token', userId: 'u', profileId: 'p', deviceId: 'd' };
    const transfer = async () => {
      const queue = createAttachmentTransferQueue(options);
      queue.wake('personal');
      await queue.idle();
      queue.stop();
    };
    await transfer();
    // 5xx 是临时故障：保持待下载并记下错误码，由队列按退避自动重试。
    expect(row).toMatchObject({ transferStatus: 'pending_download', transferError: 'HTTP_503' });
    await transfer();
    expect(row.transferStatus).toBe('ready');
    expect(attachments.save).toHaveBeenCalledOnce();
    expect(attachments.read).not.toHaveBeenCalled();
    expect(fetchImpl.mock.calls).toHaveLength(2);
    expect(fetchImpl.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
  });
});
