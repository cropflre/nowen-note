# Extension Platform V3：实验性应用运行闭环

2026-10-18，Phase 1B/1C 闭环已合入 `release/v1.5.3` 的 `b852fed1`；按维护者要求，V3 应用页面现作为 1.5.3 功能默认开放，不等待 1.6.0。默认开放不代表跨平台安全验收或正式发布完成。

> 后续 [Phase 2：Dashboard 与插件数据](./extension-platform-v3-dashboard-data.md) 已在同一 1.5.3 分支实现。以下基础运行约束继续生效，Phase 2 的方法、容量、布局和保留卸载规则见新文档。

## 可运行范围

复用现有 Manifest、ZIP 安装器、Registry、权限、策略和 HostApiBroker，新增应用目录、独立页面、固定侧栏和 MessageChannel 适配。没有第二套插件安装或业务数据系统。

应用必须是已启用、生命周期稳定、权限全部授予且策略和真实宿主版本兼容的 V3 插件。仅支持 Web 和同源部署的 DesktopFull；Capacitor 原生客户端不展示入口。ElectronLite 的 `file://` 页面与服务器跨源，不在本次支持范围。

根项目、后端包/锁文件和插件系统 `NOWEN_VERSION` 统一为 `1.5.3`；V3 Manifest 最低兼容范围改为 `>=1.5.3`。仍严格验证完整稳定版本范围，拒绝声明兼容更早宿主的包，并按真实宿主检查更高版本要求：例如 `>=1.6.0` 的插件仍不能安装到 1.5.3。没有伪造安装版本或策略绕过。

无需额外环境变量即可显示“应用”和插件管理入口。可设置 `NOWEN_EXTENSION_V3_APP_PAGES=0` 或 `NOWEN_EXTENSION_V3_CORE=0` 关闭，重启生效。既有以下开关若被显式设为 `0`/`false` 或其他非真值，也继续作为关闭覆盖；缺省/空值允许已完成的 V3 应用能力：

```text
NOWEN_EXTENSIONS_V21
NOWEN_UI_EXTENSIONS
NOWEN_UI_LAYOUT_EDITOR
NOWEN_SANDBOXED_PLUGIN_UI
NOWEN_EXTENSION_V3_CORE
NOWEN_EXTENSION_V3_APP_PAGES
```

V3 的默认值不打开旧 V2.1 声明式 UI/布局编辑、Plugin Studio、文件处理或文档类型；这些能力仍保留原来的开关和 1.6.0 兼容合同。Phase 2 的 Dashboard Widget 和结构化 Plugin Data 已默认开放，可分别使用专用开关关闭。`/api/plugins/features` 的 `targetNowenVersion: 1.6.0` 属于旧 V2.1，V3 应用按真实 `currentNowenVersion: 1.5.3` 运行。

应用模块通过“我的应用”和“应用管理”统一运行与管理入口，设置中不再保留插件分类（1.5.3 时的状态；1.6.0 的入口见 [扩展中心](./extension-center.md)）。应用管理受应用开关控制；管理员沿用现有安装、权限确认和启停流程。V3 UI 明确标为“隔离应用界面代码”，不能按旧声明式零代码扩展展示或跳过授权。

## 资源和隔离边界

每次启动重新检查安装目录内所有 `uiAssets` 的真实路径、文件类型及 SHA-256。资源总量最多 4 MiB、HTML 512 KiB、累计内联引用 4 MiB。脚本、样式、图片仅能引用清单内相对路径；远程、绝对、编码及带查询串引用拒绝。当前支持预构建的独立 JS/IIFE、CSS 和位图；CSS/字体须自行内联，不解析任意模块或资源依赖图。

后端将包内资源转为 data URL，移除 HTML 导航、嵌套框架等标签/属性，注入 SDK 引导。`POST /api/plugins/apps/:pluginId/:pageId/session` 返回随机实例、nonce 和 30 秒有效的一次性文档票据；票据仅能读取代码。文档 `GET /api/plugin-ui-v3/:ticket` 要求 iframe 请求，消费一次后失效。没有通用插件静态目录或携带宿主 Token 的资源 URL。

文档响应同时设置 `CSP sandbox allow-scripts`、`frame-ancestors 'self'`、`X-Frame-Options: SAMEORIGIN`、`no-store` 和 `no-referrer`。iframe 只有 `sandbox="allow-scripts"`，没有 `allow-same-origin`；CSP 禁止 fetch、子 frame、worker、对象和表单。宿主只在应用开关打开时给 `frame-src` 增加 self，不放宽宿主 script-src。插件不能读取宿主 DOM、localStorage、Token 或 Electron preload；Electron 主窗口显式关闭子 frame Node 集成。

**边界（1.6.0 Phase 5 实测，见[发布检查报告](./extension-experience-v16-release-check.md)）：**
- **iframe 自身导航**：iframe 自己的 CSP 禁止不了它导航自身，要靠宿主页面拦截。
  - Web 端：后端返回的应用页面带 `frame-src 'self'` 加视频站点，Chromium 实测导航到外部地址的请求不会发出。
  - 桌面端：页面来自 `file://`，meta CSP 放行任意 http/https；由 Electron 主进程拦截插件 frame 自己发起的导航（Electron 43 实测）。
  - 不经后端、只用前端 meta CSP 部署时，自身导航仍可把数据带到外部。这类部署需要在反向代理上加同等的 `frame-src`。
  - 页面出现第二次 load 时仍会销毁 Bridge。
- **桌面会话的嵌入方**：桌面会话的文档额外允许被 `file:` 页面嵌入，并且不带 `X-Frame-Options`；Web 会话保持 `'self'` 加 `SAMEORIGIN`。
- **CSP 管不到的通道**：WebRTC 等通道仍能连接外部，实测 STUN 包可以发出。响应头也拦不住：Chrome 159 不识别 CSP 的 `webrtc 'block'` 指令，加上后 STUN 包照样发出（2026-12-22 实测），安装授权界面已如实说明。因此不能声称实现了任意恶意 UI 的全面网络隔离。
- **资源配额**：iframe 不提供 CPU/内存硬配额，不能承诺对无限循环或崩溃做进程隔离。

对不可信市场插件开放前，WebRTC 通道和资源配额仍是安全验收缺口。

## Bridge 与授权

宿主只向指定 `iframe.contentWindow` 转交 MessagePort；opaque origin 要求传递时使用 `*`，身份由独占端口、随机 nonce、插件 ID、实例 ID 和协议共同绑定。不能把 `origin === 'null'` 当作授权。请求/响应都核对插件、实例和 requestId。

所有 RPC 都由宿主持有的 Bearer 凭据调用服务器。实例绑定用户、凭据摘要、插件版本/包校验值、权限快照及 workspace。API Token 不允许创建此 UI 会话。客户端提供的 storage scope 被拒绝；服务器强制个人用户 scope 或当前工作区 scope，并复用 Broker 的权限与工作区读写 ACL。

支持的方法：

| 方法 | 行为 |
| --- | --- |
| `context.get` | 返回协议、方法列表、初始主题、平台及工作区，不返回凭据 |
| `storage.get/set/delete` | 插件专属 KV；读写声明权限分别检查，工作区 viewer 不能写 |
| `data.query/get/put/delete/migrate/restore` | 操作插件声明的集合，校验插件存储权限和工作区权限 |
| `notes.list`、`tasks.list` | 返回当前空间最多 20 项可读资源的元数据，分别需要 `notes:read`、`tasks:read` |
| `tasks.create`、`tasks.update` | 在当前空间创建或更新宿主任务，需声明并获管理员授予 `tasks:write` |
| `navigation.open` | 仅接受 all/favorites/files/diary/tasks/mindmaps/ai-chat/shares 视图键 |

关闭开放模式时，Bridge 拒绝 `action.execute`、`notification.show`、密钥和任意网络调用。资源检查器会话仅提供上下文和单个资源的元数据。主题、可见性和销毁作为 `theme.changed`、`visibility.changed`、`destroy` 事件发送。SDK 导出 `getPluginAppClient()`，框架内提供 `window.NowenApp`。

### 从应用页面写入任务

需要 Nowen Note 1.6.4 或更新版本。将 `tasks:write` 加入 manifest 的 `permissions` 并由管理员授权。应用可通过 `context.get` 检测宿主是否支持这两个方法，实际调用时仍会校验授权和任务权限。

```js
await window.NowenApp.ready;
const { id } = await window.NowenApp.call("tasks.create", {
  title: "家人生日",
  dueDate: "2026-12-02",
  repeatRule: "custom",
  repeatRuleJson: { calendar: "lunar", frequency: "year", interval: 1, lunarMonth: 10, lunarDay: 24 }
});
await window.NowenApp.call("tasks.update", { taskId: id, description: "提前准备礼物" });
```

创建需要 `title`，更新需要 `taskId` 和至少一个待修改字段。也可传入 `description`、`priority`、`status`、`dueDate`、`dueAt`、`startDate`、`projectId` 和示例中的循环设置。`dueDate` 使用 YYYY-MM-DD，`dueAt` 接受本地日期时间（如 `2026-12-02T09:00`）。个人会话只可写自己的个人任务，工作区会话遵循该工作区的任务角色、项目归属和归档状态。目标空间由宿主确定，参数不接受 `workspaceId` 等身份或权限字段。

写入返回宿主任务 ID，可在待办事项中查看，并按需为任务添加提醒。截止日期和任务提醒分别设置。

限制沿用 V3 Guard：消息/响应 64 KiB、16 个并发、每分钟 120 次、会话内最多 4096 个已接受请求 ID，完整会话去重。会话 20 分钟，最多全局 128、每用户 8，待消费文档合计 16 MiB。SDK 调用超时 10 秒；写入响应丢失可能已经保存，用户应重新读取核对，不自动重试。

### 开放模式（1.6.5 起）

[开放模式](./README.md#开放模式165-起默认开启)默认开启。此时 V3 页面除上表外，还可以调用：

- [Host API](./host-api.generated.md) 的全部方法，包括 `notes.*`、`notebooks.*`、`tags.*`、`diary.*`、`mindmaps.*`、`attachments.*`、`ai.chat`、`external.fetch` 和 `capture.importUrl`。需要在 manifest 中声明对应权限，且不超过当前用户的访问权限；新建的笔记本、标签、日记和思维导图默认放在页面所在的空间。
- `action.execute`：`{ pluginId, actionId, input }`，以当前用户的身份运行已启用插件的 Action，返回 `{ executionId, result }`。

`context.get` 的 `methods` 列出当前可用的方法，页面应据此判断，不要假定开放模式一定开启。`notification.show` 仍不可用，资源检查器的范围不变。

| 限制 | 开放模式 | 关闭后 |
| --- | --- | --- |
| 单条消息、响应 | 4 MiB | 64 KiB |
| 并发、每分钟调用 | 64、3000 | 16、120 |
| 会话内请求总数 | 60,000 | 4096 |
| SDK 调用超时 | 130 秒 | 10 秒 |
| `uiAssets` 总量、HTML | 50 MiB、4 MiB | 4 MiB、512 KiB |
| 插件数据 | 见 [Dashboard 与插件数据](./extension-platform-v3-dashboard-data.md) | 同左 |

`POST /api/plugins/app-sessions/:id/{call,events,close}` 均走认证；events 为 POST SSE，nonce 放请求体而非 URL。先订阅撤销再返回 ready；禁用、权限修改、重载和卸载通知活跃实例关闭。断流、切账号/工作区、页面退出、超时和意外导航也回收实例。服务端每次 RPC 和 SSE 每秒检查权限/成员资格/策略。元数据列表通过本地生命周期事件及窗口 focus 刷新，不承诺所有客户端列表立即同步。

## 数据生命周期

KV 复用 `plugin_storage`，服务重启后数据保留，禁用/重新启用也保留。应用页面写入任务走正式任务接口，继承任务的持久化和同步规则。侧栏 pin 仅保存于当前设备，按服务器与账号隔离，不是跨设备同步功能。

卸载包含 KV 数据的 V3 应用，服务器要求显式 `deleteAppData: true`；管理界面告知管理员这将删除所有用户和工作区的该插件数据。取消卸载并禁用可保留数据。后续 Phase 2 已提供保留卸载、当前 scope 导出/恢复、集合查询、声明式迁移和 Dashboard，详见 Phase 2 文档。

## 验证与证据边界

测试均使用临时数据库/安装目录，不触碰用户数据。已移除 `futureCompatibleFixture` 和安装器/策略 monkey-patch；后端及浏览器都使用真实 1.5.3 版本校验和默认开关。浏览器服务仅隔离数据库、测试账号及监听地址，使用生产认证路由和静态构建。另验证 1.5.2 拒绝安装、更高版本插件被真实 1.5.3 拒绝，以及显式关闭时的安装/运行阻断。

本地已执行：

- 插件后端专项及 V1/V2、声明式生命周期、权限路由、供应链、沙箱和恢复回归：12 文件、52 项通过。
- 前端导航、服务器路径、运行模式和 MessageChannel：4 文件、102 项通过。
- Chrome 安装授权与应用运行浏览器验收：1 项通过（16.0 秒），覆盖后端进程重启后的持久化读取；使用真实 1.5.3 宿主并核验默认开关，不再模拟未来版本。
- 后端 TypeScript、后端生产 bundle、前端生产构建和真实 CLI 打包通过；另有包/锁文件版本一致性检查通过。SDK 构建/既有合同在上一增量已通过，本轮没有修改 SDK。
- DCC 映射检查通过；Node 22 下前端 DCC：28 文件、238 项通过。
- 后端 DCC 未全通过：运行在 `sync-v2-mobile-multidevice.test.ts` 停止；该文件 76 项中 61 项失败，首个错误为任务不存在/无权限。在未修改的 `ec223b46` 独立工作树、相同 Electron Node ABI 130 环境复现同样的 15 通过/61 失败。其余未执行文件不能记为通过。

浏览器测试 `frontend/e2e/plugin-apps.spec.ts` 使用 CLI 产物、真实登录/插件管理 UI 安装授权、应用入口、保存读取、DOM/Token 拒绝、CSP、主题事件、服务器重启、禁用恢复及意外导航回收。运行方式：

```sh
cd examples/plugins/hello-nowen-app
node ../../../packages/nowen-plugin-cli/bin/nowen-plugin.mjs pack
cd ../../../frontend
npm run build
npx playwright install chromium
npx playwright test --config playwright.plugin-apps.config.ts --reporter=line
```

Windows 的本地 better-sqlite3 如绑定 Electron ABI，可通过 `NOWEN_QA_NODE` 指定 Electron 可执行文件；测试以 `ELECTRON_RUN_AS_NODE=1` 启动，使用独立临时配置。`NOWEN_QA_BROWSER_CHANNEL=chrome` 可使用本机 Chrome。CI 使用 Node 22 安装匹配的依赖及 Chromium。

V3 专项 CI 已增加 `release/v1.5.3` 推送触发；新增 CI 配置不代表远程 Actions 已运行。Electron 成品、Docker/NAS、Android/iOS/HarmonyOS 及真实用户环境均未验收；当前不能宣称完整 V3 MVP 或跨平台安全验收完成。维护者可在 1.5.3 分支进行发布验收；Phase 2 的交付与未覆盖范围另见专门文档，安全边界与平台验收仍需补齐。
