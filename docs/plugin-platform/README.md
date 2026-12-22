# Nowen Extension Platform V1

> 💡 **零门槛快速开发**：直接看 [傻瓜式 AI 开发插件指南](./ai-foolproof-plugin-guide.md)（复制提示词给任意 AI，写上你的需求即可生成并打包 `.nowen-plugin`）。

V1 只支持服务端 Action 插件。Web、Desktop、Mobile、MCP 和 AI 都调用同一组服务端 Action API；移动端不会加载本地 Node 插件。

## 五分钟开始

`create-nowen-plugin`、`nowen-plugin` 和 `@nowen/plugin-sdk` 目前没有发布到 npm，工具要从仓库取得。需要 Node.js 24.22.1 或更高的 24.x、Git；下面的命令在 macOS、Linux 和 Windows PowerShell 里都可以逐行运行：

```bash
git clone --depth 1 https://github.com/cropflre/nowen-note.git
npm ci --prefix nowen-note/packages/nowen-plugin-sdk
npm run build --prefix nowen-note/packages/nowen-plugin-sdk
npm ci --prefix nowen-note/packages/nowen-plugin-cli
node nowen-note/packages/create-nowen-plugin/bin/create-nowen-plugin.mjs my-plugin
cd my-plugin
npm install
npm run dev
npm run pack
```

生成的项目通过本地路径引用上面克隆的仓库，请不要移动或删除它。

`npm run pack` 生成 `.nowen-plugin` 文件。管理员在“应用 → 应用管理”选择该文件，阅读第三方代码警告和权限说明后安装。[开放模式](#开放模式165-起默认开启)（默认）下安装后直接启用；关闭开放模式时，新插件先进入 `quarantined`，管理员确认权限后才能启用。

插件默认导出：

```ts
import { definePlugin } from "@nowen/plugin-sdk";

export default definePlugin({
  actions: {
    summarize: async ({ input, nowen }) => {
      const note = await nowen.notes.get({ noteId: input.noteId });
      return { text: note.contentText };
    },
  },
});
```

插件不会收到数据库句柄、JWT、密码或同步凭证。`nowen.*` 调用通过 IPC 返回后端，由 Plugin Permission、用户权限、Workspace Role 和资源 ACL 共同裁决。

## 开放模式（1.6.5 起默认开启）

开放模式面向自部署：管理员安装插件就等于信任它，服务器不再逐项审批。在服务端设置环境变量 `NOWEN_PLUGIN_OPEN_MODE=0`（`false`、`off` 同样有效）并重启，即可恢复原来的审批和限制。

| | 开放模式 | 关闭后 |
| --- | --- | --- |
| 安装插件、加载开发目录 | 授予声明的全部权限并直接启用，跳过试运行和 Node 运行时确认 | 先隔离，确认后启用 |
| `plugins-dev/` 开发目录 | 所有部署都能用，重启后保持启用；`POST /api/plugins/dev/scan` 加载目录下的全部插件 | 只限桌面端和开发环境，每次重启后重新确认 |
| `external:fetch` | 可访问任意主机，包括本机和局域网的 HTTP 服务 | 只能访问声明的主机 |
| 插件包大小 | 100 MiB，解压后 400 MiB、20,000 个文件 | 20 MiB，解压后 50 MiB、500 个文件 |
| V3 页面 | 可调用全部 Host API 和 V1/V2 插件的 Action，容量更大，见 [V3 应用页面](./extension-platform-v3-app-runtime.md#开放模式165-起) | 只有原来的方法和容量 |
| API V4 插件 | 可以安装和运行 | 不能安装，已装的停止运行，数据保留 |

两种模式都保留的规则：只有管理员能安装插件；V1–V3 插件只能使用自己声明的权限，且不超过当前用户本来的访问权限；Registry 的签名校验、安全公告和企业策略照常生效；恢复备份后所有插件进入隔离。

### API V4：开放插件

`apiVersion: 4`、`runtime: "unrestricted"` 的插件常驻在 Nowen 后端进程内，**不受沙箱和权限限制，能访问服务器上的全部数据**，只安装完全信任的来源。包内可以带 `node_modules`、`.wasm` 和二进制文件。除服务端外，还可以有前端入口（页面、侧栏、菜单、命令、工作台卡片）、编辑器扩展（Tiptap 块、CodeMirror、斜杠命令）和 MCP 工具，详见[开放插件开发指南](./unrestricted-plugin-guide.md)；`npm create nowen-plugin -- --template unrestricted` 生成全栈模板，[kitchen sink 示范](../../examples/plugins/unrestricted-kitchen-sink/)演示全部能力。设计见[规格书](./unrestricted-extension-platform-v4-spec.md)。

```js
// server/index.mjs，对应 manifest 的 "entries": { "server": "server/index.mjs" }
export async function register(ctx) {
  ctx.db.exec("CREATE TABLE IF NOT EXISTS visits(at TEXT)");
  ctx.router.get("/visits", async (c) => {
    ctx.db.prepare("INSERT INTO visits VALUES (datetime('now'))").run();
    const notes = await (await ctx.api.fetch("/api/notes")).json(); // 以当前登录用户的身份
    return c.json({ visits: ctx.db.prepare("SELECT count(*) n FROM visits").get().n, notes: notes.length });
  });
}
```

- **路由**：挂在 `/api/ext/<插件 ID>/` 下，需要登录，API Token 不能访问。`/api/ext/<插件 ID>/public/` 下的路由不需要登录，也没有用户身份，供第三方回调使用，签名由插件自己校验。
- **静态文件**：`assets` 目录和前端入口所在目录通过 `/api/ext-assets/<插件 ID>/` 提供，**任何人都能读取**，不要放密钥。服务端代码和 `manifest.json` 不会被提供。
- **核心数据**：笔记、笔记本、任务、标签、附件等必须通过 `ctx.api.fetch` 读写，这样才会经过权限检查、版本号和多端同步。直接改主数据库会让其他设备的数据不一致。
- **插件自己的数据**：`ctx.db`（SQLite）和 `ctx.dataDir` 存放在数据目录的 `plugins-data/<插件 ID>/`，不参与多端同步，但包含在完整备份里，恢复备份时一起恢复。卸载时可以选择保留。
- **其他能力**：`ctx.events` 订阅笔记、任务等事件，`ctx.scheduler` 定时执行，`ctx.logger` 写日志，`ctx.onDispose` 清理资源。类型定义见 `@nowen/plugin-sdk` 的 `UnrestrictedServerContext`（与 `backend/src/plugins/unrestrictedHost.ts` 由测试互相校验）。
- **故障**：插件路由、事件和定时任务里的错误只记入日志，不会让 Nowen 退出；启动失败的插件显示为错误状态，修好后在扩展中心重新启用，或在「设置 › 扩展管理」点重新加载。死循环和同步的长时间计算仍会卡住整个后端，这类工作请放进子进程或 Worker。

## 安全边界

- `.nowen-plugin` 是 ZIP，但禁止路径穿越、符号链接、`node_modules`、安装脚本、native addon 和可执行文件。
- 单包不超过 20MB，解压后不超过 50MB、500 个文件（开放模式下更大，见上表）；输入 256KB、输出 1MB。
- 每个插件一个子进程，单插件串行、全局最多两个执行；交互 Action 默认 10 秒，后台 Action 最多 30 秒。超时会终止 Worker。
- Community 插件仍是受信任代码模型。子进程提供故障隔离，不是安全沙箱；插件理论上仍可使用 Node 内置模块。只安装可信来源。
- 完整备份包含已安装的插件包和 `plugins-data`。恢复后所有插件进入 quarantine，授权清零；`plugins/runtime`、`plugins-dev`、执行日志不进入备份。

参见 [Manifest V1](./manifest-v1.md)、[权限与 Host API](./permissions.md) 和 [社区贡献指南](./community.md)。

V1.1 增加版本升级/回滚、Preflight、进度与重启恢复、强类型 SDK/CLI、连接配置和开放 Registry。参见 [Community Ready V1.1](./community-ready-v1.1.md) 与 [Registry V1](./registry-v1.md)。

V1.2 增加持久事件账本、工作流、时区调度、签名 Webhook、重试/幂等/死信、自动化中心与 MCP 工具。参见 [Event & Automation V1.2](./automation-v1.2.md)。

V2 增加 Publisher/Registry 双重签名、QuickJS/WASM 沙箱、不可变多版本更新、安全公告、企业策略、声明式 UI/Automation 模板和独立 Marketplace 服务。参见 [Extension Platform V2](./extension-platform-v2.md)、[GitHub Static Registry V2](./github-static-registry.md) 与 [GitHub Actions 发布模板](./plugin-publish-action.yml)。

V3 在 1.5.3 提供[隔离应用页面](./extension-platform-v3-app-runtime.md)及 [Dashboard 与插件数据](./extension-platform-v3-dashboard-data.md)。Phase 3A 的[资源检查器](./extension-platform-v3-inspector.md)需显式开启，可参考 [Resource Inspector 示例](../../examples/plugins/resource-inspector/README.md)。各阶段的平台验收与安全限制见对应文档。

1.6.0 扩展体验（扩展中心、工作台、编辑器扩展、零代码创建）的现状审计、差异矩阵、ADR 与测试基线见 [Phase 0 文档](./extension-experience-v16-phase0.md)；已交付的扩展中心见 [扩展中心](./extension-center.md)，工作台见 [工作台](./workbench.md)，编辑器扩展动作见 [编辑器扩展动作](./editor-actions.md)，创建应用（模板库、AI 设计、添加到工作台）见 [创建应用](./create-app.md)。上线准备（Phase 5）提供[使用教程](./extension-center-user-guide.md)、[插件作者指南](./plugin-author-guide-v16.md)、[迁移与回滚](./extension-experience-v16-rollback.md)和[发布检查报告](./extension-experience-v16-release-check.md)。
