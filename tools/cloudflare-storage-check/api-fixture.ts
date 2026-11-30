import "../../backend/src/cloudflare/preload";
import { DurableObject } from "cloudflare:workers";
import { bootWorkerRuntime, fetchApp } from "../../backend/src/cloudflare/app";
import { setAttachmentR2Bucket, type R2BucketLike } from "../../backend/src/services/attachment-r2";

// 合成环境：真实路由 + 真实 schema，运行在 DO 里；ATTACHMENTS 为本地 R2 模拟。
export class ApiFixture extends DurableObject<{ ATTACHMENTS?: R2BucketLike }> {
  private app?: ReturnType<typeof bootWorkerRuntime>;

  async fetch(request: Request) {
    if (!this.app) {
      const bucket = this.env.ATTACHMENTS;
      if (bucket) {
        setAttachmentR2Bucket({
          get: bucket.get.bind(bucket),
          head: bucket.head.bind(bucket),
          delete: bucket.delete.bind(bucket),
          put(key, bytes, options) {
            if (options?.httpMetadata?.contentType === "text/csv") {
              return Promise.reject(new Error("synthetic R2 put failure"));
            }
            return bucket.put(key, bytes, options);
          },
        });
      }
      this.app = bootWorkerRuntime(this.ctx.storage as never);
    }
    return fetchApp(this.app, request);
  }
}
export default { fetch: () => new Response(null, { status: 404 }) };
