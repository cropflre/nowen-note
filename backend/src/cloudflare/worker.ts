import { DurableObject } from "cloudflare:workers";
import { storageQuotaResponse } from "./storageQuota";
import { createDurableAttachmentStorage } from "./attachment-do";
import { setRuntimeAttachmentStorage } from "../services/attachment-runtime-storage";
export { AttachmentDO } from "./attachment-do";

/**
 * 生产入口：Worker 只负责路由，整个后端运行在唯一的 Durable Object「main」中。
 * 注意：不能静态 import 应用代码——JWT_SECRET 在模块加载时读取，
 * 必须先从 DO 存储取得（或首次生成）密钥，再动态加载应用。
 */
declare const __NOWEN_WORKER_VERSION__: string;

interface Env {
  NOWEN: DurableObjectNamespace;
  ASSETS: Fetcher;
  ATTACHMENTS: DurableObjectNamespace;
  CF_VERSION_METADATA?: { id: string };
  ADMIN_PASSWORD?: string;
  NOWEN_CLOUDFLARE_DEMO?: string;
}

function randomSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(48));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export class NowenDO extends DurableObject<Env> {
  private app?: { fetch(request: Request): Response | Promise<Response> };
  private resetDemo?: (day: string) => unknown;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      if (!env.ATTACHMENTS) throw new Error("Missing ATTACHMENTS SQLite Durable Object binding");
      if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 8) {
        throw new Error("ADMIN_PASSWORD secret must contain at least 8 characters");
      }
      let secret = ctx.storage.kv.get<string>("jwt_secret");
      if (!secret) {
        secret = randomSecret();
        ctx.storage.kv.put("jwt_secret", secret);
      }
      const processEnv = (globalThis as { process: { env: Record<string, string | undefined> } }).process.env;
      processEnv.JWT_SECRET = secret;
      processEnv.NODE_ENV = "production";
      processEnv.NOWEN_APP_VERSION = __NOWEN_WORKER_VERSION__;
      processEnv.ADMIN_PASSWORD = env.ADMIN_PASSWORD;
      processEnv.NOWEN_CLOUDFLARE_DEMO = env.NOWEN_CLOUDFLARE_DEMO === "1" ? "1" : "0";
      await import("./preload");
      setRuntimeAttachmentStorage(createDurableAttachmentStorage(env.ATTACHMENTS));
      const { bootWorkerRuntime, fetchApp } = await import("./app");
      const app = bootWorkerRuntime(ctx.storage, env.CF_VERSION_METADATA?.id);
      this.app = { fetch: request => fetchApp(app, request) };
      if (env.NOWEN_CLOUDFLARE_DEMO === "1") {
        const { resetDemoAccount } = await import("./demoReset");
        this.resetDemo = day => resetDemoAccount(ctx.storage, day);
      }
    });
  }

  fetch(request: Request): Response | Promise<Response> {
    return this.app!.fetch(request);
  }

  // Durable Object RPC only: no publicly reachable HTTP reset route.
  async resetDailyDemo(day: string): Promise<unknown> {
    if (!this.resetDemo) throw new Error("Demo reset is disabled");
    return this.resetDemo(day);
  }
}

export default {
  async scheduled(controller: { scheduledTime: number }, env: Env): Promise<void> {
    if (env.NOWEN_CLOUDFLARE_DEMO !== "1") return;
    // Asia/Shanghai has no DST. The day marker makes duplicate deliveries idempotent.
    const day = new Date(controller.scheduledTime + 8 * 3600_000).toISOString().slice(0, 10);
    const stub = env.NOWEN.get(env.NOWEN.idFromName("main")) as unknown as { resetDailyDemo(day: string): Promise<unknown> };
    const result = await stub.resetDailyDemo(day);
    console.log("[demo-reset]", JSON.stringify(result));
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/ws") {
      return Response.json({ code: "REALTIME_UNAVAILABLE" }, { status: 501 });
    }
    if (pathname.startsWith("/api/")) {
      // HEAD 只测网络连通性，不为定时探活唤醒数据库。GET 仍验证后端启动。
      if (pathname === "/api/health" && request.method === "HEAD") {
        return new Response(null, { headers: { "Cache-Control": "no-store" } });
      }
      try {
        return await env.NOWEN.get(env.NOWEN.idFromName("main")).fetch(request);
      } catch (error) {
        const unavailable = storageQuotaResponse(error);
        if (unavailable) return unavailable;
        throw error;
      }
    }
    return env.ASSETS.fetch(request);
  },
};
