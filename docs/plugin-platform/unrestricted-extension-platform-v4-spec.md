# Nowen Note 完全开放扩展平台（API V4 / Unrestricted）开发规格书

> **文档用途**：本规格书面向接手开发的工程师或 AI 编程助手，提供可直接落地的架构设计、接口契约、文件改动清单与验收命令。
>
> **目标定位**：为自部署与高阶用户打造**前后端完全开放**的开发者级插件平台（前端与编辑器自由度对标 Obsidian / 思源笔记；后端常驻与自定义路由自由度对标 WordPress），同时**完全兼容既有 V1 / V2 / V3 扩展体系与 Sync V2 多端数据一致性**。

---

## 0. 给开发 AI 的执行约定（必读）

1. **先读现有代码再动手**：本仓库后端使用 **Hono**（`@hono/node-server` + `better-sqlite3`，不是 Express），前端使用 **React + Vite + Tiptap + CodeMirror 6**。所有改动必须严格匹配现有代码风格与路由模式。
2. **双轨并行，禁止破坏旧轨道**：不要删除或破坏现有的 V1 / V2 / V3 插件逻辑与回归测试。新增 `apiVersion: 4` + `runtime: "unrestricted"` 轨道及 `NOWEN_PLUGIN_OPEN_MODE` 开放模式开关。
3. **两条不可突破的稳定性底线**（即便不考虑安全/权限，也必须守住，否则会损坏用户数据）：
   - **底线 A（核心业务走宿主 API，插件数据走独立 SQLite）**：插件拥有独立 SQLite 文件（`data/plugins/<pluginId>/plugin.db`）和独立文件目录，可写任意 SQL、存任意大小文件；但读写 `notes` / `notebooks` / `tasks` / `tags` / `attachments` 等宿主核心资源时，必须通过宿主内部路由（`ctx.api.fetch`）或正规 Service，避免绕过 Yjs、Sync V2 版本号、全文索引与删除墓碑。
   - **底线 B（故障隔离）**：每个前端插件槽位必须包裹在独立 `ErrorBoundary` 中；每个后端插件动态路由必须包裹在统一 `try/catch` 中。单个插件崩溃不得导致宿主白屏或后端进程退出。
4. **按里程碑（M1 → M4）分步提交与验证**：每完成一个阶段，必须跑通该阶段的构建、新增单测、既有插件回归测试及数据一致性契约检查（`node scripts/data-consistency-contract.mjs --verify`）。

---

## 1. 仓库现状与关键接入点

开发前请先核对以下现有文件：

- **后端入口与路由注册**：`backend/src/index.ts`（Hono 应用 `app`，注意 dev 入口为 `backend/src/index.hardened.ts`，打包脚本为 `backend/build.bundle.mjs`）
- **插件核心类型与 Manifest 校验**：
  - `backend/src/plugins/types.ts`
  - `backend/src/plugins/manifest.ts`
  - `backend/src/plugins/featureFlags.ts`
  - `backend/src/plugins/applicationV3.ts`
- **插件安装、权限与生命周期**：
  - `backend/src/plugins/pluginService.ts`
  - `backend/src/plugins/packageInstaller.ts`（注意数据根目录为 `process.env.ELECTRON_USER_DATA || path.join(process.cwd(), "data")`）
  - `backend/src/plugins/packageValidator.ts`
  - `backend/src/plugins/permissions.ts`
  - `backend/src/routes/plugins.ts`（用户身份由 `c.req.header("X-User-Id")` 读取，管理员校验用 `requireAdmin`）
- **V3 应用运行时与 Bridge**：
  - `backend/src/plugins/appRuntimeV3.ts`
  - `backend/src/plugins/appBridgeV3.ts`
  - `backend/src/plugins/pluginDataV3.ts`
  - `backend/src/plugins/hostApiBroker.ts`
- **内嵌 MCP 路由**：`backend/src/mcp.ts`（`createEmbeddedMcpRouter(dispatch)`）
- **前端核心挂载点**：
  - 左侧导航栏：`frontend/src/components/NavRail.tsx`
  - 编辑器右侧侧栏参考实现（网文工坊模式）：`frontend/src/components/novel-studio/NovelStudioHost.tsx`
  - 富文本编辑器（Tiptap）：`frontend/src/lib/richTextExtensions.ts`、`frontend/src/components/EditorPane.tsx`
  - Markdown 编辑器（CodeMirror 6）：`frontend/src/components/MarkdownEditorImpl.tsx`、`frontend/src/components/MarkdownSlashMenu.tsx`
  - 上下文菜单：`frontend/src/components/ContextMenu.tsx`、`frontend/src/components/RichTextContextMenu.tsx`、`frontend/src/components/KnowledgeTreeNodeMenu.tsx`
  - 工作台与插件管理：`frontend/src/components/PluginDashboard.tsx`、`frontend/src/components/PluginApps.tsx`

---

## 2. 总体设计：开放开关 + Manifest V4 契约

### 2.1 全局开放开关：`NOWEN_PLUGIN_OPEN_MODE`

在 `backend/src/plugins/featureFlags.ts` 中新增 `openMode: boolean`：

- 环境变量：`NOWEN_PLUGIN_OPEN_MODE`，**默认值为 `true`**（显式设为 `0` / `false` / `off` 时关闭，兼容保守部署模式）。
- 当 `openMode === true` 时，产生以下行为变化：
  1. **免隔离审批安装**：安装 V1/V2/V3/V4 插件或加载本地开发目录时，自动授予所有声明权限、跳过 `quarantined` 与 `nodeRuntime` 二次确认，直接进入 `enabled` / `stable` 状态。
  2. **本地开发目录全环境可用且重启持久化**：
     - 取消 `pluginService.ts` 中 `isDeveloperModeAvailable()` 仅限 Desktop/dev 的限制，Docker / 自部署 Server 同样支持 `plugins-dev/` 目录加载。
     - 取消 `PluginService` 构造时把 `source='dev'` 插件重置为 `quarantined` 和清零权限的逻辑（仅在 `openMode === false` 时保留原重置逻辑）。
  3. **放宽 V2 / V3 人为配额与网络限制**：
     - `external:fetch` 默认等价于 `allowAnyHost: true` + `allowLocalHttp: true`。
     - V3 插件存储放宽（如每插件/每空间提升至 64 MiB、单集合 10,000 条记录、单条 512 KiB，或由配置项覆盖）。
     - V3 `uiAssets` 总量上限放宽至 50 MiB，单 HTML 放宽至 4 MiB；UI Bridge 单消息放宽至 4 MiB。
     - V2/V3 打包器放行 `apiVersion: 4` 包内的 `node_modules`、`.wasm`、二进制文件与静态资源（仍禁止路径穿越 `..`）。
  4. **打通 V2 + V3 Bridge**：
     - 在 `appRuntimeV3.ts` / `appBridgeV3.ts` 中，当 `openMode === true` 时，向 V3 iframe 开放 `action.execute` 及全部 `HostApiBroker` 方法（`notes.*`、`notebooks.*`、`tags.*`、`diary.*`、`mindmaps.*`、`attachments.*`、`ai.chat`、`external.fetch`、`capture.importUrl`）。

### 2.2 Manifest V4（`apiVersion: 4, runtime: "unrestricted"`）

在 `backend/src/plugins/types.ts` 中新增 `PluginManifestV4`：

```ts
export interface PluginManifestV4 {
  id: string;                 // 如 "dev.my-super-plugin"
  name: string;
  description: string;
  version: string;
  apiVersion: 4;
  runtime: "unrestricted";
  publisher?: string;
  engines?: { nowen?: string };
  categories?: string[];
  keywords?: string[];
  icon?: string;
  /** 可选：开放模式下可省略或填 ["*"]，默认全部放行 */
  permissions?: PluginPermission[] | ["*"];
  entries: {
    /** 常驻后端入口（ESM，如 "server/index.mjs"） */
    server?: string;
    /** 宿主原生前端入口（ESM，如 "frontend/index.js"） */
    frontend?: string;
    /** 注入宿主的 CSS 文件列表（如 ["frontend/style.css"]） */
    styles?: string[];
    /** 静态资源目录（默认 "assets"，自动映射到 /api/ext-assets/:pluginId/*） */
    assetsDir?: string;
  };
  /** 兼容保留：也可同时复用现有声明式 contributions（如 settings、appPages、widgets、imageUploadHandlers 等） */
  contributes?: Partial<PluginContributionManifest> & {
    appPages?: Array<{
      id: string;
      title: string;
      entry: string;
      platforms?: Array<"web" | "desktop" | "android" | "ios">;
    }>;
  };
}
```

典型插件目录结构（支持 `plugins-dev/<dir>` 直接加载或打成 `.nowen-plugin` ZIP）：

```text
my-super-plugin/
├── manifest.json
├── server/
│   └── index.mjs          # export async function register(ctx) { ... }; export async function dispose() { ... }
├── frontend/
│   ├── index.js           # export function onload(host) { ... }; export function onunload() { ... }
│   └── style.css          # 可选全局/局部样式
└── assets/                # 可选任意静态资源（图片、wasm、worker、字体等）
```

---

## 3. 详细技术设计与接口契约

### 3.1 后端常驻运行时：`backend/src/plugins/unrestrictedHost.ts`

设计单例 `UnrestrictedPluginHost`，在 `backend/src/index.ts` 启动初始化完毕后启动，并在进程优雅退出（`SIGINT`/`SIGTERM`）时调用 `disposeAll()`。

#### 核心职责
1. **动态加载与热重载**：
   - 使用原生动态 `import(pathToFileURL(entryPath).href + "?v=" + reloadNonce)` 加载 `entries.server`（**注意**：在 `backend/build.bundle.mjs` 中确保保留原生 `import()` 不被 esbuild 静态改写，必要时用 `new Function("u", "return import(u)")` 包装）。
   - 支持单插件级 `load(record)`、`unload(pluginId)`、`reload(pluginId)`。
2. **专属 Hono 路由动态分发**：
   - 在 `backend/src/index.ts` 注册：
     - `app.all("/api/ext/:pluginId/*", unrestrictedHost.handleExtRequest)`（也兼容精确路径 `/api/ext/:pluginId`）
     - `app.get("/api/ext-assets/:pluginId/*", unrestrictedHost.handleAssetRequest)`（带正确 MIME 类型、ETag/no-cache 开发头、路径防穿越校验）
   - 路由处理流程：查找已加载的插件专属 Hono 实例 `subApp`，重写请求路径去掉 `/api/ext/:pluginId` 前缀后调用 `subApp.fetch(rewrittenRequest)`；同时透传当前已鉴权请求头（如 `X-User-Id`、工作区信息等）。插件也可显式在子路由中放行公开回调接口（如外部 Webhook）。
   - 用 `try/catch` 兜底任何同步/异步异常，返回 `500 { success: false, code: "PLUGIN_RUNTIME_ERROR", error }` 并记录日志，不崩溃主进程。
3. **独立 SQLite 与文件目录**：
   - 路径约定：
     - DB：`<dataRoot>/plugins-data/<pluginId>/plugin.db`（自动 `mkdir -p`、开启 WAL 模式）
     - 文件目录：`<dataRoot>/plugins-data/<pluginId>/files/`
   - 卸载插件时提供 `deleteAppData` 选项（默认保留，显式确认才删除目录）。
4. **注入给插件 `register(ctx)` 的 `UnrestrictedServerContext` 契约**：

```ts
export interface UnrestrictedServerContext {
  pluginId: string;
  version: string;
  pluginDir: string;
  dataDir: string;                 // 专属文件存储目录
  db: import("better-sqlite3").Database; // 专属 SQLite 实例，无配额限制
  router: Hono;                    // 挂载在 /api/ext/:pluginId/* 下
  /** 直调宿主任意内部 HTTP API（走完整认证/ACL/Sync V2 链路） */
  api: {
    fetch(path: string, init?: RequestInit & { userId?: string }): Promise<Response>;
  };
  /** 全局事件总线（与现有 automation eventCapture 对接） */
  events: {
    on(eventPattern: string, handler: (event: Record<string, unknown>) => void | Promise<void>): () => void;
    emit(eventName: string, payload: Record<string, unknown>): void;
  };
  /** 定时任务调度（插件 unload/reload 自动清理全部 timer） */
  scheduler: {
    setInterval(fn: () => void | Promise<void>, ms: number): () => void;
    cron(expression: string, fn: () => void | Promise<void>, options?: { timezone?: string }): () => void;
  };
  /** 动态注册 MCP 工具（插件 unload/reload 自动注销） */
  mcp: {
    registerTool(def: {
      name: string;
      description: string;
      inputSchema: Record<string, unknown>;
      handler: (args: Record<string, unknown>, meta: { userId: string }) => Promise<unknown>;
    }): () => void;
  };
  /** 宿主日志与清理回调 */
  logger: Pick<Console, "info" | "warn" | "error" | "debug">;
  onDispose(fn: () => void | Promise<void>): void;
}
```

#### 管理 API 扩展（`backend/src/routes/plugins.ts`）
- `GET /api/plugins/frontend-manifest`：返回所有已启用 V4 插件的 `{ id, name, version, frontendUrl, styleUrls, assetsBaseUrl, reloadNonce }`。
- `POST /api/plugins/:id/reload`：热重载指定 V4 插件（服务端 `unload + load`，并递增 `reloadNonce` 通知前端刷新）。
- `POST /api/plugins/dev/scan`：扫描 `plugins-dev/` 目录，自动发现并注册/加载所有带 `manifest.json` 的开发插件。

---

### 3.2 内嵌 MCP 动态工具桥接：`backend/src/mcp.ts`

在 `backend/src/mcp.ts` 中新增动态工具注册表：
- 暴露 `registerDynamicMcpTool(pluginId, def)` / `unregisterPluginMcpTools(pluginId)`。
- 在 MCP `tools/list` 响应中合并内置工具与已启用插件注册的动态工具（命名建议默认加前缀或校验不与内置 `nowen_*` 冲突）。
- 在 MCP `tools/call` 中路由到对应的插件 `handler`，自动传入当前鉴权用户的 `userId`。

---

### 3.3 前端原生 ESM 加载器与 `window.NowenHost` SDK

#### 新增核心文件
1. `frontend/src/lib/unrestrictedPluginHost.ts`（插件前端运行时管理器）
2. `frontend/src/components/PluginSlotRenderer.tsx`（通用槽位渲染组件，带 `ErrorBoundary`）
3. `frontend/src/components/PluginEditorSidebarHost.tsx`（泛化 `NovelStudioHost`，承接任意开放插件注册的编辑器右侧栏/底部抽屉）

#### `window.NowenHost` 暴露能力契约

```ts
export interface NowenFrontendHostApi {
  /** 共享宿主依赖，便于 React 插件零体积开发 */
  React: typeof import("react");
  ReactDOM: typeof import("react-dom/client");

  /** 宿主与插件请求封装（自动携带登录态、workspaceId、serverUrl） */
  api: {
    fetch(path: string, init?: RequestInit): Promise<Response>;
    extFetch(pluginId: string, path: string, init?: RequestInit): Promise<Response>;
  };

  /** 当前响应式上下文 */
  context: {
    getState(): {
      userId: string | null;
      workspaceId: string | null;
      theme: "light" | "dark";
      activeNoteId: string | null;
    };
    subscribe(listener: () => void): () => void;
  };

  /** 6 大 UI 槽位注册（全部返回 disposer 函数，onunload 自动兜底清理） */
  ui: {
    registerNavItem(item: {
      id: string;
      label: string;
      icon: string | React.ReactNode; // 支持 SVG 字符串或 ReactNode
      route: string;                  // 映射至 /ext/:pluginId/:subPath
      render: PluginViewRenderer;
    }): () => void;

    registerEditorSidebar(panel: {
      id: string;
      title: string;
      icon?: string | React.ReactNode;
      position?: "right" | "bottom";
      render: PluginViewRenderer<EditorPanelContext>;
    }): () => void;

    registerContextMenuItem(item: {
      id: string;
      target: "note" | "notebook" | "editor" | "task" | "attachment";
      label: string;
      icon?: string;
      when?: (ctx: Record<string, unknown>) => boolean;
      onClick: (ctx: Record<string, unknown>) => void | Promise<void>;
    }): () => void;

    registerDashboardWidget(widget: {
      id: string;
      title: string;
      defaultSize?: "small" | "medium" | "large";
      render: PluginViewRenderer;
    }): () => void;

    registerCommand(cmd: {
      id: string;
      title: string;
      shortcut?: string;              // 如 "Mod+Shift+K"
      run: () => void | Promise<void>;
    }): () => void;

    registerStatusBarItem(item: {
      id: string;
      align?: "left" | "right";
      render: PluginViewRenderer;
    }): () => void;

    showToast(message: string, type?: "info" | "success" | "warning" | "error"): void;
    openModal(options: { title: string; width?: number | string; render: PluginViewRenderer<{ close: () => void }> }): () => void;
    navigate(path: string): void;
  };

  /** 编辑器内核扩展注册 */
  editor: {
    registerTiptapExtension(ext: {
      id: string;
      createExtension: () => unknown; // Tiptap Extension / Node / Mark
      markdownRule?: {
        name: string;
        filter: string | ((node: HTMLElement) => boolean);
        replacement: (content: string, node: HTMLElement) => string;
      };
    }): () => void;

    registerCodeMirrorExtension(ext: {
      id: string;
      createExtension: () => unknown; // CodeMirror 6 Extension
    }): () => void;

    registerSlashCommand(cmd: {
      id: string;
      label: string;
      description?: string;
      keywords?: string[];
      run: (ctx: EditorActionRuntimeContext) => void | Promise<void>;
    }): () => void;

    on(event: "note.open" | "selection.change" | "before.save", handler: (payload: any) => void): () => void;
    getActiveEditor(): ActiveEditorBridge | null;
  };
}

/** 同时兼容原生 DOM 挂载（Vue/Svelte/纯JS）与 React 组件 */
export type PluginViewRenderer<TProps = Record<string, unknown>> =
  | { type: "dom"; mount: (container: HTMLElement, props: TProps) => void | (() => void) }
  | { type: "react"; Component: React.ComponentType<TProps> };
```

#### 前端热加载流程
1. 应用完成登录初始化后，`unrestrictedPluginHost.bootstrap()` 请求 `GET /api/plugins/frontend-manifest`。
2. 逐个注入 `<link rel="stylesheet" data-nowen-plugin-style="<id>">` 并执行 `const mod = await import(item.frontendUrl)`。
3. 为每个插件创建隔离作用域的 `scopedHost`（自动追踪该插件注册的所有 UI 槽位、事件监听、编辑器扩展），调用 `await mod.onload?.(scopedHost)`。
4. 插件热重载或禁用时，执行 `await mod.onunload?.()` 并自动调用该插件所有未手动释放的 disposer + 移除其 `<link>` 样式表。

---

### 3.4 编辑器内核动态扩展细节

1. **Tiptap 接入（`frontend/src/lib/richTextExtensions.ts` & `EditorPane.tsx`）**：
   - `getRichTextExtensions()` 追加合并 `unrestrictedPluginHost.getTiptapExtensions()`。
   - `addRichTextMarkdownRules(td)` 遍历注册的 `markdownRule` 并调用 `td.addRule(...)`，确保富文本自定义块切回 Markdown 或导出时不丢失。
   - 当有新的编辑器扩展热加载或卸载时，通过递增一个 `editorExtensionRevision` key 触发当前编辑器安全重建（仅在非脏状态或用户确认重载时，避免丢失未保存编辑）。
2. **CodeMirror 6 接入（`frontend/src/components/MarkdownEditorImpl.tsx`）**：
   - 利用 CodeMirror 6 的 `Compartment` 机制为插件扩展预留动态槽位，插件加载/卸载时直接通过 `view.dispatch({ effects: pluginCompartment.reconfigure(...) })` **无损热生效，无需重建编辑器**。

---

## 4. 分阶段实施路线图（M1 ~ M4）

### Milestone 1：开放模式 + 后端常驻平台 + V2/V3 限制解封
**涉及文件**：
- 修改：`backend/src/plugins/featureFlags.ts`、`backend/src/plugins/types.ts`、`backend/src/plugins/manifest.ts`、`backend/src/plugins/packageValidator.ts`、`backend/src/plugins/packageInstaller.ts`、`backend/src/plugins/pluginService.ts`、`backend/src/plugins/appRuntimeV3.ts`、`backend/src/plugins/appBridgeV3.ts`、`backend/src/plugins/pluginDataV3.ts`、`backend/src/routes/plugins.ts`、`backend/src/index.ts`
- 新增：`backend/src/plugins/unrestrictedHost.ts`、`backend/tests/unrestricted-plugin-host.test.ts`

**交付标准**：
- `NOWEN_PLUGIN_OPEN_MODE=1`（默认开启）下，支持安装和从 `plugins-dev/` 加载 `apiVersion: 4, runtime: "unrestricted"` 插件，免隔离审批，重启自动恢复启用。
- `/api/ext/:pluginId/*` 动态路由（含 JSON 与 SSE）、`/api/ext-assets/:pluginId/*` 静态服务、独立 `plugin.db` SQLite、`ctx.api.fetch()`、`scheduler`、`reload` 全链路打通。
- V3 Bridge 在开放模式下放开 `action.execute` 与全量 `HostApiBroker` 方法，配额放宽。

### Milestone 2：前端原生 ESM 运行时 + 6 大 UI 槽位 + 样式注入
**涉及文件**：
- 新增：`frontend/src/lib/unrestrictedPluginHost.ts`、`frontend/src/components/PluginSlotRenderer.tsx`、`frontend/src/components/PluginEditorSidebarHost.tsx`
- 修改：`frontend/src/App.tsx`、`frontend/src/components/NavRail.tsx`、`frontend/src/components/EditorPane.tsx`、`frontend/src/components/MarkdownEditorImpl.tsx`、`frontend/src/components/ContextMenu.tsx`、`frontend/src/components/RichTextContextMenu.tsx`、`frontend/src/components/KnowledgeTreeNodeMenu.tsx`、`frontend/src/components/PluginDashboard.tsx`、`frontend/src/components/PluginApps.tsx`（补充热重载/扫描本地目录按钮）

**交付标准**：
- 前端自动加载已启用的 V4 插件 ESM 与 CSS，支持 `type: "dom"` 和 `type: "react"` 两种渲染模式。
- 左侧导航栏 + `/ext/:pluginId/*` 整页视图、编辑器右侧栏、右键菜单、工作台自由卡片、全局命令/快捷键、Toast/Modal 均可正常注册与卸载。
- 任意插件组件抛异常时被 `ErrorBoundary` 兜底，不影响宿主界面操作。

### Milestone 3：Tiptap / CodeMirror 6 编辑器内核扩展 + 动态 MCP 工具
**涉及文件**：
- 修改：`frontend/src/lib/richTextExtensions.ts`、`frontend/src/components/EditorPane.tsx`、`frontend/src/components/MarkdownEditorImpl.tsx`、`frontend/src/components/MarkdownSlashMenu.tsx`、`backend/src/mcp.ts`、`backend/src/plugins/unrestrictedHost.ts`
- 新增：完整端到端示范插件 `examples/plugins/unrestricted-kitchen-sink/`（同时演示：独立 SQLite + 自定义 Hono REST/SSE 路由 + 左侧栏页面 + 编辑器右侧栏 + 自定义 Tiptap 交互块与 Markdown 互转 + 动态 MCP Tool）

**交付标准**：
- 自定义 Tiptap 块可在富文本中插入、交互、保存、刷新保留，且切到 Markdown 再切回不丢结构。
- CodeMirror 6 扩展通过 `Compartment` 热生效。
- MCP 客户端执行 `tools/list` 和 `tools/call` 可见并成功调用插件注册的工具。

### Milestone 4：SDK 类型、脚手架与文档收尾
**涉及文件**：
- 修改：`packages/nowen-plugin-sdk/`（导出 V4 前后端完整 TypeScript 类型）、`packages/create-nowen-plugin/`（新增 `unrestricted` 全栈模板）
- 新增：中文开发者指南 `docs/plugin-platform/unrestricted-plugin-guide.md`

---

## 5. 验证与回归清单（每阶段必跑）

```bash
# 1. 后端 TypeScript 与 bundle 构建
cd backend && npm run build:tsc && npm run build

# 2. 后端插件相关回归测试（注意保留旧 V1/V2/V3 全部通过）
cd backend && node --import tsx --import ./tests/setup-db-isolation.ts --test \
  tests/unrestricted-plugin-host.test.ts \
  tests/plugin-platform.test.ts \
  tests/plugin-platform-routes.test.ts \
  tests/extension-platform-v2.test.ts \
  tests/plugin-novel-studio-lifecycle.test.ts

# 3. 前端类型检查、构建与单测
cd frontend && npm run build && npm run test:run

# 4. 数据一致性契约校验
node scripts/data-consistency-contract.mjs --verify
```

---

## 6. 建议发给其他 AI 时的启动提示词（可直接复制）

> 请阅读项目中的 `AGENTS.md` 与 `docs/plugin-platform/unrestricted-extension-platform-v4-spec.md`。
> 请严格按照规格书实现 Nowen Note 完全开放扩展平台（API V4 / `unrestricted`）。
> - 默认采用规格书中的推荐方案：`NOWEN_PLUGIN_OPEN_MODE` 默认开启；插件拥有独立 SQLite，宿主核心业务经 `ctx.api.fetch` 操作以保证 Sync V2 一致性；前端同时支持原生 DOM 挂载与宿主 React 共享；首期聚焦 Web 与 Desktop。
> - 请从 **Milestone 1** 开始实现，先核对涉及文件并列出精确改动，再编写代码与测试，跑通本阶段全部验收命令后向我汇报结果，确认后再进入 Milestone 2。
