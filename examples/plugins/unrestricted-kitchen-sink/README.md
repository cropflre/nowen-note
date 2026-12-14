# Kitchen Sink：API V4 开放插件示范

一个插件演示 V4 的全部扩展点，可以直接当模板改。需要服务端开启插件开放模式（`NOWEN_PLUGIN_OPEN_MODE`，默认开启）。

| 能力 | 位置 | 说明 |
|---|---|---|
| 独立 SQLite | `server/index.mjs` → `ctx.db` | 计数器存在插件自己的数据库 `plugins-data/dev.kitchen-sink/plugin.db`，与笔记主库分开 |
| 自定义 REST / SSE 路由 | `ctx.router` | `/api/ext/dev.kitchen-sink/counters…`；`/stream` 是事件流，计数变化实时推送 |
| 读取 Nowen 数据 | `ctx.api.fetch("/api/notes?limit=5")` | 走与界面相同的路由和权限，代表当前登录用户 |
| MCP 工具 | `ctx.mcp.registerTool` | `kitchen_counter_get`、`kitchen_recent_notes`，出现在内置 MCP 的 `tools/list` 中 |
| 左侧栏页面 | `host.ui.registerNavItem` | 打开 `/ext/dev.kitchen-sink/home` |
| 编辑器侧栏 | `host.ui.registerEditorSidebar` | 原生 DOM 渲染，跟随当前笔记和选区 |
| 可交互的 Tiptap 块 | `host.editor.registerTiptapExtension` | 计数器块：块里只存计数器 ID，数值在插件数据库；点「+1」实时刷新 |
| Markdown 互转 | 同上的 `markdownRule` | 切到 Markdown 时写成一行 HTML，切回富文本由 `parseHTML` 读回 |
| CodeMirror 扩展 | `host.editor.registerCodeMirrorExtension` | Markdown 编辑器里高亮 `TODO`，加载/卸载插件时立即生效 |
| 斜杠命令 | `host.editor.registerSlashCommand` | 富文本和 Markdown 中输入 `/` →「插入计数器」 |
| 命令与快捷键 | `host.ui.registerCommand` | `Mod+Alt+K` 打开示范页面，也在命令面板里 |

## 加载方式

- **开发目录**：把整个目录复制到数据目录下的 `plugins-dev/`（Docker 一般是 `/app/data/plugins-dev/`，桌面端是用户数据目录下的 `plugins-dev/`），然后在扩展中心「管理员操作 → 扫描本地开发插件」。改代码后再扫描一次即可热重载，页面不需要刷新。
- **插件包**：把目录内容打成 ZIP（`manifest.json` 在根目录），扩展名改为 `.nowen-plugin`，在扩展中心上传。

## 写自己的插件时要注意

- **编辑器扩展必须用宿主提供的库创建**：`await host.editor.libraries()` 返回 Nowen 自己用的 `@tiptap/core`、`@tiptap/react`、`@codemirror/state`、`@codemirror/view`。自己再打包一份会与编辑器不兼容。
- **插件未加载时，笔记里的插件内容不会丢**：插件被停用、还没加载完，或在没有该插件的设备上打开笔记时，它的节点会显示为占位块，原样保存；插件重新加载后恢复。富文本编辑器在插件扩展变化时会提示「重新加载编辑器」，确认没有未保存内容后才重建。
- **atom 块要写 `markdownRule`**：否则切到 Markdown 时它会作为占位 HTML 保留（不丢数据，但 Markdown 里看不出内容）。规则输出的 HTML 要能被节点自己的 `parseHTML` 识别。
- **读写笔记、任务等核心数据只用 `ctx.api.fetch`**：这样权限、版本号、同步和全文索引才会照常工作。在 MCP 工具里，`ctx.api.fetch` 使用调用方的 API Token，受它的权限范围和 MCP 只读设置限制。
