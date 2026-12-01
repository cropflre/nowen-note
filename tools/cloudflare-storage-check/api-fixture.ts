import "../../backend/src/cloudflare/preload";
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

export class ApiFixture extends DurableObject<{ ATTACHMENTS?: DurableObjectNamespace }> {
  private app?: ReturnType<typeof bootWorkerRuntime>;

  fetch(request: Request) {
    if (!this.app) {
      if (this.env.ATTACHMENTS) setRuntimeAttachmentStorage(createDurableAttachmentStorage(this.env.ATTACHMENTS));
      this.app = bootWorkerRuntime(this.ctx.storage as never);
    }
    return fetchApp(this.app, request);
  }
}

export default { fetch: () => new Response(null, { status: 404 }) };
