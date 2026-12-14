import "../../backend/src/cloudflare/preload";
import worker from "../../backend/src/cloudflare/worker";
import { DurableObject } from "cloudflare:workers";
import { AttachmentDO, createDurableAttachmentStorage } from "../../backend/src/cloudflare/attachment-do";
import { bootWorkerRuntime, fetchApp } from "../../backend/src/cloudflare/app";
import { setRuntimeAttachmentStorage } from "../../backend/src/services/attachment-runtime-storage";

export class AttachmentFixture extends AttachmentDO {
  protected override readonly maxDatabaseBytes = 2_000_000;

  keys() {
    return JSON.stringify(this.ctx.storage.sql.exec("SELECT key FROM attachment_objects ORDER BY key").toArray().map(row => row.key));
  }
}

export class ApiFixture extends DurableObject<{ ATTACHMENTS?: DurableObjectNamespace; VERSION?: string }> {
  private app?: ReturnType<typeof bootWorkerRuntime>;

  private bootReads = 0;

  getBootReads() {
    return this.bootReads;
  }

  fetch(request: Request) {
    if (!this.app) {
      if (this.env.ATTACHMENTS) setRuntimeAttachmentStorage(createDurableAttachmentStorage(this.env.ATTACHMENTS));
      const storage = this.ctx.storage;
      this.app = bootWorkerRuntime({
        kv: storage.kv,
        transactionSync: storage.transactionSync.bind(storage),
        sql: { exec: (sql: string, ...values: any[]) => {
          const cursor = storage.sql.exec(sql, ...values);
          return { toArray: () => {
            const result = cursor.toArray();
            if (!this.app) this.bootReads += cursor.rowsRead;
            return result;
          }};
        }},
      } as never, this.env.VERSION ?? "test-version");
    }
    return fetchApp(this.app, request);
  }
}

// 模拟 DO 初始化时读取配额耗尽，探活不应唤醒 DO。
export default {
  fetch(request: Request) {
    return worker.fetch(request, {
      NOWEN: {
        idFromName: () => "main",
        get: () => ({ fetch: async () => { throw new Error("Exceeded allowed rows read in Durable Objects free tier."); } }),
      },
    } as never);
  },
};
