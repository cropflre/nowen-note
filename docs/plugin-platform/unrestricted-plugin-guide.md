# 开放插件（API V4）开发指南

开放插件（`apiVersion: 4`, `runtime: "unrestricted"`）在 Nowen 里**直接运行**：服务端代码常驻 Nowen 进程，前端代码作为原生 ES 模块加载进 Nowen 页面。它能注册自己的 HTTP 路由、拥有独立的 SQLite 数据库、往编辑器里加自定义块、给内置 MCP 加工具。

和 V1–V3 的区别只有一句话：**V4 没有沙箱，也没有逐项的权限审批。** 它适合自部署和高级用户，不适合安装来源不明的插件。

- 只有管理员能安装、加载或重载插件。
- 插件代码与 Nowen 同权限运行，能做 Nowen 进程能做的任何事。
- 服务端开关 `NOWEN_PLUGIN_OPEN_MODE` 默认开启；设为 `0` / `false` / `off` 时，V4 插件停止运行，也不能再安装（错误码 `PLUGIN_OPEN_MODE_REQUIRED`），已有插件数据仍保留。

规格设计见 [unrestricted-extension-platform-v4-spec.md](./unrestricted-extension-platform-v4-spec.md)；可运行的完整示范见 [examples/plugins/unrestricted-kitchen-sink](../../examples/plugins/unrestricted-kitchen-sink/)。

---

## 1. 快速开始

先按[插件作者指南](./plugin-author-guide-v16.md#开发流程)从仓库准备工具，然后：

```bash
node nowen-note/packages/create-nowen-plugin/bin/create-nowen-plugin.mjs my-plugin --template unrestricted --id dev.my-plugin --name "My Plugin"
```

生成的项目不需要构建：

```text
my-plugin/
├── manifest.json
├── server/index.mjs      # export async function register(ctx) { ... }
├── frontend/index.js     # export function onload(host) { ... }
├── frontend/style.css
├── package.json          # validate / doctor / pack / check
└── tsconfig.json         # 只用于 npm run check（JSDoc 类型检查）
```

**开发循环**

1. 把项目目录复制或软链接到 Nowen 数据目录下的 `plugins-dev/`：
   - Docker：`/app/data/plugins-dev/`
   - 桌面端：用户数据目录下的 `plugins-dev/`
   - 从源码运行：`<启动目录>/data/plugins-dev/`
2. 管理员在「扩展中心 → 管理员操作 → 扫描本地开发插件」（或「设置 → 插件 → 开发者 → 扫描 plugins-dev」）。新目录会被注册并启用；已注册的会重新加载。
3. 改代码后再扫描一次即热重载：服务端 `unload + load`，前端换上新模块，**页面不用刷新**。单个插件也可以在插件设置里点「重新加载」（`POST /api/plugins/:id/reload`）。

**发布**：`npm install && npm run pack` 生成 `dist/<id>-<version>.nowen-plugin`，在扩展中心上传。打包时包含入口文件所在的顶层目录（连同其中的 `node_modules`、`.wasm` 等）、`assetsDir` 和 `README.md`，不含点文件。

**类型**：`npm run check` 按 `@nowen/plugin-sdk` 的类型检查 JSDoc。用 TypeScript 写也可以，自行编译成 ESM 即可；SDK 导出 `UnrestrictedServerContext`、`NowenFrontendHostApi`、`PluginManifestV4` 等类型。

---

## 2. Manifest

```json
{
  "id": "dev.my-plugin",
  "name": "My Plugin",
  "description": "…",
  "version": "0.1.0",
  "apiVersion": 4,
  "runtime": "unrestricted",
  "entries": {
    "server": "server/index.mjs",
    "frontend": "frontend/index.js",
    "styles": ["frontend/style.css"],
    "assetsDir": "assets"
  }
}
```

- `entries.server` 和 `entries.frontend` 至少要有一个，路径必须在插件目录内。
- `permissions` 可以省略：开放模式下全部放行。
- `engines.nowen` 可选。注意，不支持 V4 的旧版本本来就拒绝 `apiVersion: 4`。

---

## 3. 服务端：`register(ctx)`

```js
/** @param {import("@nowen/plugin-sdk").UnrestrictedServerContext} ctx */
export async function register(ctx) { … }
export async function dispose() { … }   // 可选
```

- `register` 须在 30 秒内完成，抛错即视为启动失败，插件进入 error 状态且不留下任何注册。
- 卸载或重载时先调用 `ctx.onDispose` 注册的回调和导出的 `dispose()`（限时 5 秒），然后自动注销该插件注册的全部路由、定时器、事件订阅和 MCP 工具，并关闭它的数据库。
- 插件代码里未捕获的异常和 Promise 拒绝会记到该插件名下（日志前缀 `[plugin:<id>]`），**不会让 Nowen 退出**。
- 如果 Nowen 在加载某插件时整个进程崩溃，下次启动会跳过它并标记错误，确认后手动重新加载即可。

| 成员 | 说明 |
|---|---|
| `ctx.db` | 插件自己的 SQLite（better-sqlite3，WAL），文件在 `<数据目录>/plugins-data/<id>/plugin.db`。可执行任意 SQL，没有配额。 |
| `ctx.dataDir` | 插件自己的文件目录 `<数据目录>/plugins-data/<id>/files/`。 |
| `ctx.router` | 一个 Hono 应用，挂在 `/api/ext/<id>/*`，详见下文。 |
| `ctx.api.fetch(path, init)` | 在进程内调用 Nowen 的 HTTP API，例如 `"/api/notes"`，详见下文。 |
| `ctx.events.on(pattern, handler)` | 订阅 Nowen 事件：`"note.created"`、`"note.*"` 或 `"*"`。 |
| `ctx.events.emit(name, payload)` | 只发给已加载的插件，不落库，也不触发自动化。 |
| `ctx.scheduler.setInterval(fn, ms)` / `cron(expr, fn, { timezone })` | 上一轮还没跑完时不会再启动下一轮；插件卸载时自动停止。 |
| `ctx.mcp.registerTool(def)` | 见第 6 节。 |
| `ctx.logger`、`ctx.pluginId`、`ctx.version`、`ctx.pluginDir` | 日志与插件自身信息。 |

### 路由

```js
ctx.router.get("/items", (c) => c.json(ctx.db.prepare("SELECT * FROM items").all()));
ctx.router.post("/items", async (c) => { const body = await c.req.json(); …; return c.json(row, 201); });
ctx.router.get("/stream", () => new Response(readableStream, { headers: { "Content-Type": "text/event-stream" } }));
```

- **认证**：`/api/ext/<id>/*` 位于登录中间件之后。请求头 `X-User-Id` 是已核验的当前用户，客户端伪造的身份头会被丢弃。
- **公开路由**：`/api/ext/<id>/public/*` 不需要登录，适合外部 Webhook 回调。这类请求**没有身份**，`ctx.api.fetch` 也不会沿用安装者的权限，必须显式传 `userId`。
- **异常**：路由抛出的异常返回 `500 { code: "PLUGIN_RUNTIME_ERROR" }`；公开路由不返回错误详情。
- **SSE**：插件重载时，进行中的事件流会被结束，客户端应重新连接。浏览器的 `EventSource` 不能带登录 Token，前端请用 `host.api.extFetch` 读取流（参考 kitchen sink）。

### 读写 Nowen 数据：只用 `ctx.api.fetch`

笔记、笔记本、任务、标签、附件等核心数据**必须**通过 `ctx.api.fetch` 读写。它在进程内走与界面相同的路由，所以以下保证照常成立：
- 权限检查；
- 版本号与冲突检测；
- Sync V2 的 Outbox 和变更流；
- 全文索引与事件。

`ctx.api.fetch` 代表谁：

| 调用场景 | 代表的用户 |
|---|---|
| 处理插件路由请求时 | 当前请求的用户 |
| 处理事件时 | 触发事件的用户 |
| 定时任务等后台工作 | 安装者 |
| 传入 `{ userId }` 时 | 指定的用户 |
| 在 MCP 工具里 | 调用方本人，使用其 API Token（见第 6 节） |

插件通过 `ctx.api.fetch` 写入后又触发自己的事件处理时，嵌套层数受限，以防无限循环（`AUTOMATION_LOOP_DETECTED`）。

**代码层面拦不住插件直接打开 Nowen 的主数据库，但千万不要这样做**：那会绕过上面全部保证，在多设备同步下损坏数据。

### 卸载与数据

卸载时默认**保留** `plugins-data/<id>/`；只有在卸载时明确选择删除数据（`deleteAppData`），才会删除这个目录。

插件自己的数据**不参与多端同步，也不在 Nowen 的完整备份里**；需要备份时请一并复制 `plugins-data/<id>/`。

插件与 Nowen 共用一个进程：死循环或长时间的同步计算会卡住整个后端，这类工作请放进子进程或 Worker。

---

## 4. 前端：`onload(host)`

```js
/** @param {import("@nowen/plugin-sdk").NowenFrontendHostApi} host */
export async function onload(host) { … }
export function onunload() { … }   // 可选
```

**加载时机**：登录后，Nowen 读取 `GET /api/plugins/frontend-manifest`，先注入样式表，再 `import()` 前端入口并调用 `onload`。在当前页面里启用、停用、重载或卸载插件（包括扫描开发目录）时立即生效，不用刷新；其他已打开的页面和设备在刷新或重新登录后更新。

**入口与资源**：
- 入口和样式由 `/api/ext-assets/<id>/~<nonce>/…` 提供；URL 带重载序号，所以入口里的相对 `import` 在重载后也会拿到新文件。
- 资源无需登录即可读取，因此**只**提供 `assetsDir`、前端入口和样式所在的目录，不会提供服务端代码或 `manifest.json`。

**自动清理**：
- 每个 `register*` 都返回一个释放函数。插件卸载时，未释放的注册会自动清理，并移除它的样式表。
- 卸载后再注册会抛错；同一插件重复使用同一个 id 也会抛错。

**错误隔离**：
- 每个插件界面渲染在独立的错误边界里：组件抛错时，只在自己的位置显示「界面出错 / 重试」，Nowen 其余部分照常使用。
- 菜单、命令、快捷键回调出错时，只弹出提示。

### 渲染方式

界面可以用两种方式渲染：

```js
{ type: "dom", mount: (container, props) => { …; return () => { /* 清理 */ }; } }   // 原生 DOM、Vue、Svelte 都行
{ type: "react", Component: MyComponent }                                           // 用 host.React 写
```

- React 组件要用 `host.React`（与 Nowen 共用同一个 React）创建；没有 JSX 编译时，用 `host.React.createElement`。
- `props` 变化时，DOM 视图会重新 mount。

### 界面

| API | 出现位置与 props |
|---|---|
| `ui.registerNavItem({ id, label, icon, route, render })` | 左侧导航栏图标。点击打开 `/ext/<id>/<route>` 整页，props 为 `{ path }`：`/ext/<id>/` 之后的完整路径，可用来做子路由。 |
| `ui.registerEditorSidebar({ id, title, icon, position, render })` | 编辑器工具栏按钮，打开右侧栏（`position: "bottom"` 为底部抽屉）。props 为 `{ note: { id, title, notebookId, contentFormat }, canWrite, close }`。面板挂在编辑器外层，切换笔记时不重建，只更新 props。 |
| `ui.registerContextMenuItem({ id, target, label, icon, when, onClick })` | 右键菜单。`target` 见下方说明。 |
| `ui.registerDashboardWidget({ id, title, defaultSize, render })` | 扩展中心「工作台」中，已保存布局下方的插件卡片区。 |
| `ui.registerCommand({ id, title, shortcut, run })` | 命令面板（Cmd/Ctrl+K）。`shortcut` 如 `"Mod+Shift+K"`，Mod 在 macOS 为 ⌘、其他平台为 Ctrl；Nowen 自己的快捷键优先。 |
| `ui.registerStatusBarItem({ id, align, render })` | 窗口底角的浮动小条。 |
| `ui.showToast(msg, type)`、`ui.openModal({ title, width, render })`、`ui.navigate(path)` | 提示、对话框（props 为 `{ close }`，Esc 关闭）、应用内跳转。 |

右键菜单的 `target` 与 `onClick` 收到的 ctx：

| target | 出现位置 | ctx |
|---|---|---|
| `note`、`notebook`、`attachment` | 知识树 | `{ id, nodeId, title, resourceType, workspaceId }` |
| `task` | 待办 | `{ id, title, projectId }` |
| `editor` | 富文本编辑器、Markdown 编辑器 | `{ noteId, selectionText, from, to }`，`from` / `to` 是当前编辑器的文档位置 |

Markdown 编辑器只在有插件菜单项时显示这个菜单，否则保留浏览器自带菜单；按住 Shift 右键始终是浏览器菜单。`onload()` 超过 10 秒、`onunload()` 超过 5 秒没有完成时，Nowen 不再等待：前者把插件标为异常并清理它注册的内容，两者都不影响其他插件。

### 请求与上下文

- `host.api.fetch("/api/notes")`：以当前用户身份请求 Nowen API，只接受 `/api/` 开头的路径。当前工作区从 `host.context.getState().workspaceId` 读取。
- `host.api.extFetch(pluginId, "/items")`：请求某个插件服务端入口的路由（`/api/ext/<pluginId>/items`）。
- `host.context.getState()` 返回 `{ userId, workspaceId, theme, activeNoteId }`；`host.context.subscribe(listener)` 在这些值变化时通知。
- `window.NowenHost` 提供 `React`、`ReactDOM`、`api`、`context`、`editorLibraries()`，供 `onload` 之外的代码使用。注册界面必须用 `onload` 收到的 `host`，Nowen 才能在卸载时清理干净。

---

## 5. 编辑器扩展

### 用宿主的库

```js
const { tiptap, codemirror } = await host.editor.libraries();
// tiptap.core = @tiptap/core, tiptap.react = @tiptap/react, codemirror.state / codemirror.view
```

扩展**必须**用这些库创建：Tiptap 和 CodeMirror 都要求与编辑器使用同一份代码，自己打包的副本无法共用。

### Tiptap 节点、标记与 Markdown 互转

```js
host.editor.registerTiptapExtension({
  id: "counter",
  createExtension: () => tiptap.core.Node.create({
    name: "myCounter", group: "block", atom: true,
    addAttributes: () => ({ value: { default: 0, parseHTML: (el) => Number(el.dataset.value), renderHTML: (a) => ({ "data-value": a.value }) } }),
    parseHTML: () => [{ tag: "div[data-my-counter]" }],
    renderHTML: ({ HTMLAttributes }) => ["div", { ...HTMLAttributes, "data-my-counter": "" }],
    addNodeView: () => tiptap.react.ReactNodeViewRenderer(CounterView),
  }),
  markdownRule: {
    name: "myCounter",
    filter: (el) => el.hasAttribute("data-my-counter"),
    replacement: (_content, el) => `\n\n<div data-my-counter="" data-value="${el.dataset.value}"></div>\n\n`,
  },
});
```

**Markdown 规则**：
- `markdownRule` 是一条 Turndown 规则，在笔记切换到 Markdown 或导出 Markdown 时使用。
- 输出要能被节点自己的 `parseHTML` 识别，这样切回富文本时才能还原成原来的块；最简单的做法是输出一行 HTML。
- 空元素（atom 块常见的 `<div …></div>`）也会交给这条规则处理。
- 规则抛错时，该块原样保留为 HTML。
- 没写规则的插件节点，在 Markdown 里以占位 HTML 保留，切回富文本时恢复。

**插件不在时，内容不会丢**：

以下情况下，笔记里可能有当前没加载的插件节点：
- 插件已停用；
- 插件还没加载完；
- 在没装该插件的设备上打开笔记。

这时节点会显示为「插件内容：对应插件未加载，内容已原样保留」的占位块，原始数据随笔记一起保存、导出、在 Markdown 间转换；插件重新加载后，再打开笔记即恢复。设计插件时请保证：
- **块里存的数据能独立还原**：外部数据（例如插件数据库里的值）用 ID 关联，不要只存在内存里。
- **不要给 Nowen 自带的节点加属性**（`addGlobalAttributes`）：插件不在时，这些属性没有占位保护。

**热更新**：插件的 Tiptap 扩展变化时，已打开的富文本编辑器会提示「重新加载编辑器」。点击后先提交待保存的修改，确认没有未保存的草稿才重建；新打开的笔记直接使用新扩展。

### CodeMirror（Markdown 编辑器）

```js
const { ViewPlugin, Decoration, MatchDecorator } = codemirror.view;
host.editor.registerCodeMirrorExtension({ id: "todo", createExtension: () => ViewPlugin.fromClass(…) });
```

- 扩展经 `Compartment` 应用到所有打开的 Markdown 编辑器：注册和卸载**立即生效**，不需要重建编辑器。
- CodeMirror 拒绝的扩展会被跳过并记录日志，不会影响编辑器。

### 斜杠命令、事件与当前编辑器

```js
host.editor.registerSlashCommand({ id: "insert", label: "插入示例", keywords: ["demo"], run: ({ noteId, editor }) => editor.insertText("…") });
host.editor.on("note.open", ({ noteId }) => …);
host.editor.on("selection.change", ({ noteId, editor, from, to, text }) => …);   // editor: "tiptap" | "markdown"
host.editor.on("before.save", ({ noteId, content, contentText }) => …);           // 只通知，不能修改或阻止保存
const active = host.editor.getActiveEditor();                                     // { kind, noteId, getText, getSelectionText, insertText, tiptap?, codemirror? }
```

- **斜杠命令**在富文本和 Markdown 编辑器里都会出现在「插件」分组。
- **`run`** 收到的 `editor` 已定位到触发命令的编辑器；富文本的 `editor.tiptap` 是 Tiptap Editor，Markdown 的 `editor.codemirror` 是 EditorView。
- **`before.save`** 只用于通知：处理函数不能修改或阻止保存。

---

## 6. MCP 工具

```js
ctx.mcp.registerTool({
  name: "my_plugin_search",                      // 字母、数字、_、-，不能以 nowen_ 开头，全局唯一
  description: "…",
  inputSchema: { type: "object", properties: { q: { type: "string" } } },
  handler: async (args, { userId }) => {
    const res = await ctx.api.fetch("/api/notes?limit=20");
    const notes = await res.json();
    return notes.filter((note) => String(note.title).includes(String(args.q)));   // 作为 JSON 文本返回；也可以直接返回 { content: [...] }
  },
});
```

**列出与调用**：
- 工具出现在内置 MCP 服务（`/mcp`，需在「设置」中启用）的 `tools/list` 里，`tools/call` 交给插件处理。
- handler 抛错时，返回 `isError: true` 的结果，而不是协议错误。

**权限**：工具里的 `ctx.api.fetch` 使用**调用方的 API Token**，因此：
- 生效的是 Token 的权限范围、笔记本授权和 MCP「允许写入」开关；只读时，写请求抛出 `MCP_READ_ONLY`。
- 不能用 `userId` 代表别人（`PLUGIN_API_USER_MISMATCH`）。
- 插件读写自己的 `ctx.db` 不受这些限制。如果工具会改动重要的插件数据，请在 handler 里自行判断。

---

## 7. 排错

| 现象 | 查看 / 原因 |
|---|---|
| 扫描或安装报 `PLUGIN_OPEN_MODE_REQUIRED` | 服务端关闭了 `NOWEN_PLUGIN_OPEN_MODE`。 |
| 插件状态为 error | 插件详情里的 lastError，以及服务端日志中的 `[plugin:<id>] 启动出错`。 |
| 路由返回 404 `PLUGIN_NOT_ENABLED` | 插件未启用，或 `register` 失败。 |
| 路由返回 500 `PLUGIN_RUNTIME_ERROR` | 处理函数抛错，详情在服务端日志。 |
| 前端没反应 | 浏览器控制台中的 `[plugin:<id>] 前端启动失败`；样式与入口地址见 `GET /api/plugins/frontend-manifest`。 |
| 编辑器扩展「不兼容」或 CodeMirror 扩展被跳过 | 没有用 `host.editor.libraries()` 提供的库。 |
| 富文本中出现「插件内容…未加载」 | 对应插件没加载；启用后点「重新加载编辑器」或重新打开笔记。 |
| MCP 工具调用报 `MCP_READ_ONLY` | MCP 设置未允许写入。 |

## 8. 目前的范围

- **平台**：首期面向 Web 与桌面端。安卓端与鸿蒙端未验证。
- **Word 编辑器与外部导入**：不加载插件编辑器扩展，插件块在其中按占位内容保留。
- **工作台卡片**：不参与布局编辑（排序 / 隐藏 / 调整大小）。
- **退出**：Nowen 正常关停时（Docker 的 SIGTERM、桌面端退出）会调用插件的清理回调，但总共只等 1.5 秒，以免拖慢保存笔记；重要数据不要留到 `dispose()` 才写。
