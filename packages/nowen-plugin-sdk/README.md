# @nowen/plugin-sdk

Nowen Extension Platform V2 的强类型 SDK，同时兼容 V1。插件只导出 `definePlugin({ actions })`；数据访问必须通过执行上下文中的 `nowen` Host API，不会得到数据库句柄、连接密钥或登录 Token。SDK 提供资源类型、执行上下文、标准错误码、`nowen.progress()` 和 `nowen.runtime.capabilities()`。

```ts
import { definePlugin } from "@nowen/plugin-sdk";

export default definePlugin({
  actions: {
    hello: async ({ input }) => ({ text: `Hello ${input.name ?? "Nowen"}` }),
  },
});
```

## 开放插件（API V4）

V4 插件常驻 Nowen 进程，前后端都不经沙箱。SDK 导出它们的类型：`PluginManifestV4`、服务端 `register(ctx)` 收到的 `UnrestrictedServerContext`、前端 `onload(host)` 收到的 `NowenFrontendHostApi`，以及 `defineServerPlugin` / `defineFrontendPlugin`（运行时原样返回）。这些类型与宿主实现由测试互相校验。

```ts
import { defineServerPlugin } from "@nowen/plugin-sdk";

export const { register } = defineServerPlugin({
  async register(ctx) {
    ctx.db.exec("CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY)");
    ctx.router.get("/items", (c) => c.json(ctx.db.prepare("SELECT id FROM items").all()));
  },
});
```

不经构建的纯 JS 插件可用 JSDoc 获得同样的提示：`/** @param {import("@nowen/plugin-sdk").UnrestrictedServerContext} ctx */`。完整说明见 `docs/plugin-platform/unrestricted-plugin-guide.md`，`npm create nowen-plugin -- --template unrestricted` 可生成全栈模板。
