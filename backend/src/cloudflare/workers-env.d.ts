// 仅为让 tsc 编译 worker.ts：最小化声明 Workers 运行时类型，不引入 @cloudflare/workers-types。
declare module "cloudflare:workers" {
  export class DurableObject<Env = unknown> {
    constructor(ctx: DurableObjectState, env: Env);
    protected ctx: DurableObjectState;
    protected env: Env;
  }
}
interface DurableObjectState {
  storage: {
    kv: { get<T>(key: string): T | undefined; put(key: string, value: unknown): void };
    sql: {
      readonly databaseSize: number;
      exec(query: string, ...bindings: unknown[]): { toArray(): Array<Record<string, unknown>>; raw(): Iterable<unknown[]> };
    };
    transactionSync<T>(fn: () => T): T;
  };
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>;
}
interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Response | Promise<Response> };
}
interface Fetcher {
  fetch(request: Request): Response | Promise<Response>;
}
