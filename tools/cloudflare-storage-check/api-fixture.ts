import "../../backend/src/cloudflare/preload";
import { DurableObject } from "cloudflare:workers";
import { bootWorkerRuntime, fetchApp } from "../../backend/src/cloudflare/app";

// 合成环境：真实路由 + 真实 schema，运行在 DO 里。
export class ApiFixture extends DurableObject {
  private app?: ReturnType<typeof bootWorkerRuntime>;

  async fetch(request: Request) {
    this.app ??= bootWorkerRuntime(this.ctx.storage as never);
    return fetchApp(this.app, request);
  }
}
export default { fetch: () => new Response(null, { status: 404 }) };
