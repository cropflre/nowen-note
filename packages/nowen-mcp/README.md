# nowen-mcp

Nowen Note MCP Server，让支持 Model Context Protocol 的 AI 客户端在授权范围内搜索、读取和维护笔记。支持独立 stdio/HTTP，以及官方 Docker 镜像的可选内置 HTTP 接入。

> 完整用户教程：[中文安装指南](../../docs/tutorials/mcp.md) · [English guide](../../docs/tutorials/mcp.en.md)

## Docker 内置方式

包含此功能的新镜像可在「设置 → 连接 AI 助手」中选择助手并点击「连接」。默认全选当前可授权的全部笔记本，也可逐个调整；支持所选范围内笔记的查看、新建、修改和移入回收站，共享只读笔记仍不可修改。管理员点击连接时会自动开启服务与写入。
地址为 `https://你的域名/mcp`，与 Web/API 共用端口；客户端使用各自的个人 API Token。
连接前服务默认关闭，授权默认永久，也可填写有效天数；开关和授权随数据卷持久化。已有只读连接需断开后重新连接；删除仍需预览与明确确认，不支持永久删除。无需在宿主机安装本包。
操作步骤和代理要求见 [Docker 部署教程](../../docs/tutorials/docker-deploy.md)。

内置入口 `dist/embedded-http.js` 仅由后端加载，不要把它作为 stdio 启动脚本。
开发与权限测试前需在本目录执行 `npm ci && npm run build`。
下方源码安装和独立 HTTP 网关方式继续保留；独立网关密钥与内置入口的个人 Token 不能混用。

## 独立部署要求

- Node.js 24.22.1+（24.x LTS）
- npm
- 一个可以从当前电脑访问的 Nowen Note 服务
- 推荐使用 restricted Personal API Token

## 从仓库安装

```bash
git clone https://github.com/cropflre/nowen-note.git
cd nowen-note/packages/nowen-mcp
npm install
npm run build
```

构建产物：

```text
dist/scoped-entry.js
```

该文件是稳定启动器加载的内部构建入口，不应直接配置给 MCP 客户端。

稳定启动器（客户端应配置这个文件）：

```text
bin/nowen-mcp.mjs
```

快速检查：

```bash
node ./bin/nowen-mcp.mjs
```

stdio Server 正常情况下会等待客户端输入并保持静默。没有立即退出或报错即说明脚本可以启动，按 `Ctrl+C` 结束。


## 启动诊断与运行日志

稳定启动器会在真正加载 `dist/scoped-entry.js` 之前检查 Node.js 版本、`NOWEN_URL` 和构建入口，并把结构化日志写入 **stderr**。stdout 仅用于 MCP stdio 协议，不会被普通日志污染。

常见错误会给出稳定错误码和解决建议：

- `ENTRY_NOT_FOUND`：执行 `npm install && npm run build`；
- `DEPENDENCY_NOT_FOUND`：依赖或构建产物不完整，重新安装并构建；
- `INVALID_NOWEN_URL`：修正服务地址；
- `uncaught_exception` / `unhandled_rejection`：日志包含完整 stack；
- `stdin_closed` / `shutdown_signal`：明确记录父进程关闭或信号退出。

调试长会话时可选开启心跳，默认关闭：

```text
NOWEN_MCP_HEARTBEAT_MS=300000
```

心跳只写 stderr，并包含 PID、运行时长和内存使用；允许范围为 10000～86400000 毫秒。
## 最小客户端配置

```json
{
  "mcpServers": {
    "nowen-note": {
      "command": "node",
      "args": [
        "/absolute/path/to/nowen-note/packages/nowen-mcp/bin/nowen-mcp.mjs"
      ],
      "env": {
        "NOWEN_URL": "http://192.168.1.20:3001",
        "NOWEN_API_TOKEN": "nkn_xxx"
      }
    }
  }
}
```

必须替换：

- `args` 中的脚本绝对路径；
- `NOWEN_URL`；
- `NOWEN_API_TOKEN`。

Windows JSON 路径示例：

```json
"C:\\Users\\YourName\\nowen-note\\packages\\nowen-mcp\\bin\\nowen-mcp.mjs"
```

Linux、macOS 和 WSL 必须填写以 `/` 开头的真实绝对路径，例如 `/home/user/nowen-note/packages/nowen-mcp/bin/nowen-mcp.mjs`，不能省略开头的 `/`。

VS Code 的 `.vscode/mcp.json` 使用顶层 `servers` 字段：

```json
{
  "servers": {
    "nowen-note": {
      "type": "stdio",
      "command": "node",
      "args": [
        "/absolute/path/to/nowen-note/packages/nowen-mcp/bin/nowen-mcp.mjs"
      ],
      "env": {
        "NOWEN_URL": "http://192.168.1.20:3001",
        "NOWEN_API_TOKEN": "nkn_xxx"
      }
    }
  }
}
```

## Claude Code

```bash
claude mcp add nowen-note --scope user \
  --env NOWEN_URL=http://192.168.1.20:3001 \
  --env NOWEN_API_TOKEN=nkn_xxx \
  -- node /home/user/nowen-note/packages/nowen-mcp/bin/nowen-mcp.mjs
```

验证：

```bash
claude mcp get nowen-note
claude mcp list
```

## 环境变量

| 变量 | 说明 | 默认值 |
|---|---|---|
| `NOWEN_URL` | Nowen Note 服务地址 | `http://localhost:3001` |
| `NOWEN_API_TOKEN` | Personal API Token | — |
| `NOWEN_USERNAME` | 可选显式用户名认证 | 不设置 |
| `NOWEN_PASSWORD` | 可选显式密码认证 | 不设置 |
| `ALLOWED_NOTEBOOK_IDS` | MCP 本地笔记本白名单，逗号分隔 | 未启用 |
| `MCP_ACCESS_MODE` | `read-only` 或 `read-write` | `read-write` |
| `MCP_ENABLE_DANGEROUS_TOOLS` | 是否开放插件执行、工作流运行、Webhook 创建、备份创建 | `false` |
| `MCP_INCLUDE_DESCENDANTS` | 本地白名单是否包含子笔记本 | `false` |
| `NOWEN_MCP_HEARTBEAT_MS` | 可选 stderr 心跳间隔（毫秒），0/off 关闭 | `0` |

认证优先级：

1. `NOWEN_API_TOKEN`
2. `NOWEN_USERNAME` + `NOWEN_PASSWORD`

## 常用命令

```bash
npm run dev
npm run build
npm start
npm test
```

- `npm run dev`：监听源码并启动开发 Server。
- `npm run build`：编译到 `dist/`。
- `npm start`：运行已构建的 Server。
- `npm test`：构建并执行作用域策略测试。

## 更新

```bash
git pull
cd packages/nowen-mcp
npm install
npm run build
```

更新后重启 MCP 客户端或在客户端中 Restart Server。

## 安全建议

- 每个 AI 客户端使用独立 Token。
- 先用只读 Token 验证，再按需增加写权限。
- 不要把 Token 提交到 Git 仓库。
- `NOWEN_URL` 指向 NAS 时，先从客户端电脑浏览器验证地址可访问。
- 权限结果为：用户 ACL、Token scopes、Token 笔记本授权以及本地 MCP 白名单的交集。

## v1.5.2 MCP 能力扩展

新增以下 MCP 工具，均复用原有 REST 业务逻辑和服务端 ACL：

| 能力 | MCP 工具 |
| --- | --- |
| 个人任务更新 | `nowen_update_task` |
| 创建个人子任务 | `nowen_create_subtask` |
| 完成后的任务树归档/恢复 | `nowen_archive_task` |
| 个人项目 | `nowen_list_task_projects`、`nowen_create_task_project`、`nowen_update_task_project` |
| 任务与个人项目关联 | `nowen_assign_task_project` |
| 笔记元数据 | `nowen_set_note_flags`（收藏/置顶） |
| 安全移动笔记 | `nowen_move_note`（默认预览；实际操作必须传入预览版本） |
| 统一知识树查询 | `nowen_get_knowledge_tree`（只读；可按工作区查询，覆盖多个空间时必须指定） |

### 重要权限说明

- 任务和项目工具使用 `tasks:read` / `tasks:write` Token scopes，且 **只支持本人个人空间**。创建子任务、关联项目时，后端会核对父任务和项目实际归属。
- 知识树查询使用 `notebooks:read`，restricted Token 只返回授权笔记本以及所允许的子树。未授权节点及对应笔记的密码授权元数据不会返回。
- 笔记移动依赖 `notes:write`，当前源笔记与目标笔记本必须都有权限。执行前先调用 `nowen_move_note`（省略 `dryRun`），随后在确认移动方案后提交 `dryRun=false` 和 `expectedVersion`。发生版本冲突时重新预览。
- `MCP_ACCESS_MODE=read-only` **独立于** `ALLOWED_NOTEBOOK_IDS` 生效；本地白名单未设置时也会拦截写入请求。仅受限知识库问答和登录认证用途的 POST 例外；AI Chat 可能触发副作用，因此也会被阻止。
- 系统级自动化、Webhook、备份、管理员操作仍遵循已有 Token 权限约束；restricted Token 不会因为此次扩展获得这些权限。
- P2 已增加**独立、默认关闭的 Streamable HTTP 网关**及个人工作流预览/执行，**没有**开放公网直连、系统级事件重放、任意插件自动执行或团队自动化操作；跨客户端真实部署仍需验收。

### 开发验证

```bash
cd packages/nowen-mcp
npm ci
npm test
```

GitHub Actions 见 `.github/workflows/mcp-scope-and-tools-ci.yml`。

## P0 安全能力与集成验收

### 知识树安全闭环

新增 `nowen_preview_knowledge_tree_change` 与 `nowen_apply_knowledge_tree_change`：

1. 先用预览工具选择 `create`、`rename`、`move`、`trash`、`restore`，查看标题、目标目录、受影响节点数、`revision`（移动、删除、恢复还返回 `subtreeRevision`）。
2. 向用户确认操作对象和范围；**AI 返回预览并不代表用户已经授权执行**。
3. 再用执行工具传入完全相同的参数、预览生成的 `expectedRevision`、必要的 `expectedSubtreeRevision`，以及明确的 `confirmation`。删除使用 `MOVE_TREE_TO_TRASH`，恢复使用 `RESTORE_TREE`，其他使用 `APPLY_TREE_CHANGE`。
4. 后端检查父目录、当前节点、所有后代的授权和预览版本；不符返回 403/409，必须重新预览。删除始终进入可恢复的回收站，绝不执行永久删除。

P0 支持**本人个人空间**，以及（v1.6.0 起）restricted PAT **显式授权的团队笔记本**内普通文件夹和 Markdown 笔记的创建、重命名、移动、软删除、恢复。团队目录必须传 `workspaceId`；源节点、目标父节点和整个子树都要属于该团队并在授权范围内，团队成员身份与角色在每次请求时复核，团队中移动和移入回收站默认只有团队管理员可执行。受限 PAT 必须授予 `notebooks:read`、`notebooks:write`（快速连接不授予，需要在开发者令牌页开启），操作笔记还需要 `notes:write`；本地白名单适用时，在受限文件夹下创建/恢复子目录还需要 `MCP_INCLUDE_DESCENDANTS=true`。跨空间移动、unrestricted Token 修改团队目录、高级文件类型、批量删除、权限管理不属于此阶段。

### 团队空间（v1.6.0）

- `nowen_list_notebooks` 返回 `notebookId`、`notebookName`、`workspaceId`（`personal` / 团队 ID / 他人共享为 `null`）、`workspaceName`、`permission`、`parentId`、`noteCount`，并保留旧字段 `id`、`name`、`icon`、`color`。
- `nowen_list_notes`、`nowen_search`、`nowen_list_notebooks` 新增可选 `workspaceId`；不传时 restricted Token 只在授权笔记本内工作。
- `nowen_get_knowledge_tree` 在连接覆盖多个空间且未指定 `workspaceId` 时返回错误并列出可选空间，不会自行猜测。
- 最终权限 = Token scopes ∩ Token 笔记本授权 ∩ 当前团队成员权限 ∩ 资源 ACL ∩ MCP 服务写入开关。详见 [MCP 教程的团队空间一节](../../docs/tutorials/mcp.md#团队空间授权v160)。

### 笔记删除及账号安全

- `nowen_delete_note` 默认预览。执行软删除需提供 `dryRun=false`、匹配的 `expectedVersion` 和 `confirmation=MOVE_TO_TRASH`。设置 `permanent=true` 总是被拒绝；永久删除只能通过主应用回收站完成。
- `MCP_ACCESS_MODE=read-only` 即使没有配置 `ALLOWED_NOTEBOOK_IDS` 也会拒绝写入；同时拒绝可能触发插件和任务副作用的 AI Chat。
- **不再默认使用 `admin/admin123` 登录**。推荐 `NOWEN_API_TOKEN`，或者同时显式设置 `NOWEN_USERNAME` 与 `NOWEN_PASSWORD`。PAT 无效时不会回退到账号密码。
- 插件执行、工作流手动运行、Webhook 创建及备份创建等外部/管理副作用工具默认关闭；仅管理员充分审查 Token 权限与 MCP 客户端授权流程后，才可以显式设置 `MCP_ENABLE_DANGEROUS_TOOLS=true`。此开关不是服务端授权的替代，Token scopes 和 ACL 仍会执行。
- 预览修订值、确认字符串是操作安全防线，不是用户身份验证；实际人机确认仍由 MCP 宿主客户端提供，服务端会独立验证 ACL 与 Token grants。

### 已自动化验证的 P0 场景

`npm test` 包含：MCP 构建、笔记本范围和只读策略、被删除子目录授权、修订指纹/子树冲突、真实 MCP SDK stdio 客户端调用（使用隔离的模拟 HTTP 后端）。CI 中另运行真实知识树路由 + SQLite 的 API Token 集成测试，覆盖越权节点、未授权目标、预览冲突、回收站删除/恢复。**仍需要在实际 Claude Desktop/Codex 客户端、真实账号和多端同步环境执行发布验收。**

## v1.5.2 P1：个人网盘与任务成果复盘

本阶段新增以下 **8 个** MCP 工具，复用既有网盘 API 与任务快照业务服务，不另建文件存储与任务数据库：

| 功能 | MCP 工具 |
| --- | --- |
| 网盘文件夹列表 | `nowen_list_file_folders` |
| 网盘文件搜索、分页 | `nowen_list_managed_files` |
| 文件回收站 | `nowen_list_file_trash` |
| 网盘整理预览 | `nowen_preview_file_change` |
| 网盘整理执行 | `nowen_apply_file_change` |
| 任务成果转笔记预览 | `nowen_preview_task_to_note` |
| 任务成果转笔记执行 | `nowen_save_task_to_note` |
| 单任务顺序调整 | `nowen_reorder_task` |

### 网盘整理的傻瓜式流程

1. 通过 `nowen_list_file_folders`、`nowen_list_managed_files` 查看文件与目录；通过 `nowen_list_file_trash` 查看回收站。
2. 调用 `nowen_preview_file_change` 选择 `create_folder`、`update_folder`、`rename_file`、`move_files`、`restore_files`。其中 `update_folder` 支持仅改名、仅移动或同时调整；`move_files` 单次最多 50 个，`parentId=null` 表示未归档。
3. AI 将预览结果（文件名、数量、源目录、目标目录）展示给用户，**仅在宿主客户端获得明确授权后**，传同一组参数、`expectedRevision` 和 `confirmation` 调用 `nowen_apply_file_change`。恢复必须使用 `RESTORE_FILES`，其他使用 `APPLY_FILE_CHANGE`。
4. 后端再次校验 Token scopes、用户归属、源文件夹/名称或回收站时间。如果数据变化，返回 409，AI 必须重新预览。网盘目录同步尚未完成时不得强行写入。

**网盘安全约束**：由于现有 `attachment_folders` 是用户级数据、没有笔记本资源字段，网盘 MCP 工具**必须使用未绑定 `ALLOWED_NOTEBOOK_IDS` 的个人 API Token**。受限笔记本资源的 Token 暂不能访问网盘目录，防止跨笔记本泄露；建议新建仅包含 `notes:read`、`attachments:write` 的专用个人 Token，避免与普通笔记 Agent 共用。只允许管理 `uploadSource=file_manager`、归属于本人个人空间的文件；禁止跨团队操作、永久清理、直接整理编辑器附件。无需也不允许为此放开 `MCP_ENABLE_DANGEROUS_TOOLS`。

### 任务成果与排序

- `nowen_preview_task_to_note` 会读取任务的现有标题、Markdown 详情、最后修改时间，预览保存位置。用户确认后调用 `nowen_save_task_to_note` 并传 `expectedRevision` 与 `confirmation=SAVE_TASK_NOTE`；后端验证个人任务归属、目标笔记本写权限及任务未被修改，并使用幂等请求号。**原任务不删除、不转移；附件由现有服务安全复制，笔记可独立保存**。
- `nowen_reorder_task` 默认预览；确认后传 `dryRun=false`、`expectedUpdatedAt`、`expectedSortOrder`、`confirmation=REORDER_TASK`。单任务排序不会改变父子关系和项目归属。
- 这些功能使用 `tasks:read`/`tasks:write` 和笔记快照所需的 `notes:write` scopes。restricted Token 保存任务笔记时，还必须对目标笔记本具有写入授权。首次运行建议用非正式数据检验多端同步。

### 验证与边界

专项 CI 包括真实 MCP SDK stdio 客户端 + 隔离 HTTP 后端的 P1 端到端调用，以及后端 API Token 安全测试。涉及文件位置、名称和回收站恢复的预览冲突均必须阻止危险操作。**P1 未开放跨空间文件搬运、自动永久删除、全量批量操作以及会破坏原笔记附件引用关系的重写**。正式发布仍需 Windows/macOS/Android 及浏览器实际回归。

## P2：自动化管理、HTTP 网关与可视化连接中心

新增 5 个 MCP 工具：

- `nowen_get_workflow`：读取个人工作流详情、版本和触发规则
- `nowen_list_workflow_runs`：读取该工作流的运行历史
- `nowen_preview_workflow_change`：预览创建、编辑、启停和删除，返回修订指纹
- `nowen_apply_workflow_change`：用户确认后执行，后端再次验证 Token ACL 和修订版本
- `nowen_mcp_diagnostics`：查看传输模式、只读状态与危险操作授权情况（不输出密钥）

管理个人自动化的 PAT 需要新增的 `automations:read`、`automations:write` scopes。所有 PAT 无论 restricted/unrestricted 都只能读取、修改**自己创建的个人工作流**。系统状态、工作区自动化、事件重放、直接手动运行等端点不由此开放。新增工作流默认禁用；更新前必须先停用。含插件 Action 或 Webhook 的定义要求 `MCP_ENABLE_DANGEROUS_TOOLS=true` 明确开启，且仍由后端校验插件是否存在。删除需要 `DELETE_WORKFLOW` 确认。**应当在 MCP 宿主客户端显示预览并征得用户明确同意，模型自行填写确认词不等于人工批准。**

### 远程 Streamable HTTP（默认关闭）

`npm run start:http` 只有在提供单独网关密钥及 Nowen PAT 时才会启动。

```bash
cd packages/nowen-mcp
npm ci
npm run build
export NOWEN_URL="http://127.0.0.1:3001"
export NOWEN_API_TOKEN="nkn_your_personal_api_token"
export NOWEN_MCP_HTTP_TOKEN="$(openssl rand -hex 32)"
export MCP_ACCESS_MODE="read-only"
export NOWEN_MCP_HTTP_HOST="127.0.0.1"
export NOWEN_MCP_HTTP_PORT="3133"
npm run start:http
```

随后可在本机用 `http://127.0.0.1:3133/mcp` 连接 MCP 客户端，在请求头发送 `Authorization: Bearer <NOWEN_MCP_HTTP_TOKEN>`。这个**独立网关密钥不是 Nowen PAT**，不可互相替代。服务器固定绑定回环地址；从公网使用时，请在可信的 HTTPS 反向代理（含 Host 转发和认证控制）之后暴露 `/mcp`，**不可直接绑定 0.0.0.0**。如果使用浏览器 Origin 请求，须明确配置 `NOWEN_MCP_HTTP_ALLOWED_ORIGINS` 精确域名列表；默认拒绝所有带 Origin 的请求。

默认只读；如确需写入，必须同时设置 `MCP_ACCESS_MODE=read-write` 和 `NOWEN_MCP_HTTP_ALLOW_WRITE=true`。建议始终先创建短期、最小权限 PAT，浏览器和其他代理不能共享该 Token。服务端限制 Host、Origin、请求体积，并提供非认证健康探测 `/health`（只报告服务活性，不泄露凭据）。HTTP 使用 **stateless JSON response** 模式，不支持会话恢复及服务端主动推送事件；后续若需长连接或公网多用户 OAuth，必须另做权限隔离方案。

### 可视化管理入口

设置 → **连接 AI 助手**，选择助手并连接即可；默认全选当前笔记本，自动生成授权并检测内置 HTTP 服务。独立 stdio/HTTP 部署仍按上文配置，所需的个人 Token 可在「账号安全 → 开发者访问令牌」创建；独立网关的启停与 TLS/反向代理由服务器运维管理。

### 自动化验收范围

CI 运行 HTTP 网关认证/Origin/Host/超大负载测试、后端 PAT 所有权/启停/并发版本测试，以及原有 P0/P1 MCP stdio 协议测试。真实多客户端并发、HTTPS 代理和全部桌面/移动端联调尚未执行，不应将专项 CI 通过误认为已经可以合并整个 v1.5.2。

## v1.6.0：统一 AI 迁移中心

`nowen_migration_capabilities/create/stage/upload/preview/status/retry/cancel/pause/resume/undo` 复用 `/api/migrations`。MCP 只准备和跟踪任务；**没有 approve 工具**。用户在 Nowen 的「设置 → 数据管理 → 导入与迁移」查看预览并确认，服务器将审批绑定到真实登录会话和当前预览。`undo` 工具仅查询撤销条件，实际撤销也在 Nowen 中确认。

迁移工具必须使用个人 API Token；准备数据需要 `MCP_ACCESS_MODE=read-write`、`export:import`、笔记和笔记本写权限，带标签/附件时还需对应权限。受限 Token 和本地白名单需允许目标笔记本及其后代；只读模式可查询状态。`stage` 每次最多 50 条 NMF v1 笔记、512 KiB JSON，响应只返回摘要。大正文和附件使用文件包或字节上传；stdio 的 `upload` 用文件 Blob 流式读取用户授权的本地普通文件，HTTP MCP 拒绝所有本地路径（原附件上传工具同样受此限制）。

Phase 1 的 `capabilities` 包含 `sourceAdapters`、`resumableUploads`、`uploadChunkBytes`。服务器支持会话时，stdio `nowen_migration_upload` 增量计算完整文件哈希，按 4 MiB 分块及每块 SHA-256 上传。中断后对同一任务再次调用相同文件会使用服务端已确认偏移；同一上传标识不能改换文件。24 小时会话过期后，允许重新开始时从 0 上传。旧服务器仍可使用兼容的单次字节接口。会话完成只是文件交接，继续用 `status` 查询扫描和导入结果；文件校验失败不能视为部分成功。ZIP 上限仍为 512 MiB。

Notion Markdown/HTML/CSV 和思源原生 ZIP 进入同一 NMF 写入链路。Notion CSV 仅暂存有界标量来源属性并报告未迁移字段名，不转换成笔记属性或数据库；思源输出 Markdown，嵌套块和包外引用保留思源链接，特殊组件降级并报告。预览中的来源变化必须处理，用户可在 Nowen 选择跳过、保留已有或创建副本，并重新批准；**MCP 没有逐项决策或覆盖工具**。这些适配不表示历史、评论、权限或平台组件已无损迁移。详见 [迁移教程](../../docs/tutorials/ai-migration.md)。

复用 Skill 位于 [`.agents/skills/nowen-migration`](../../.agents/skills/nowen-migration/SKILL.md)，并在 `.claude/skills` 保持镜像。自动化使用真实 MCP SDK Client 验证 stdio 和受保护 Streamable HTTP，但后端是隔离测试服务；这不代表 WorkBuddy、Qoder/QoderWork、Claude Code、Codex 或豆包工作实际版本已经验收。没有可用 MCP 的客户端可以生成标准文件包，由用户上传。

The migration tools share `/api/migrations` and require a personal API token. They prepare data and return compact progress summaries; they cannot approve an import or execute undo. Human approval happens in Nowen and is bound to a validated login session and the current preview. Staging is limited to 50 notes and 512 KiB JSON per call. Large bodies and assets use files: stdio uploads stream a user-authorized local file, while HTTP MCP never reads a caller-supplied server path. Real SDK transport tests do not certify third-party client versions; standard file packages remain the fallback.

Phase 1 capabilities advertise source adapters and resumable uploads. When supported by the server, stdio upload hashes the file incrementally and sends 4 MiB chunks with individual SHA-256 checks. Repeating the same file upload for the same job resumes from the confirmed offset; expired 24-hour sessions restart at zero when allowed. Older servers retain the single-request fallback. A complete upload is only a verified file handoff: continue polling job status. The 512 MiB ZIP limit is unchanged. Notion CSV values are bounded staged source metadata with field-name reporting, not note properties or databases. Siyuan is converted to Markdown; nested block references retain source links and unsupported components are downgraded. Changed-source decisions and renewed approval happen in Nowen; MCP has no per-item decision or overwrite tool. These adapters do not promise lossless history, comments, permissions or platform components.

Phase 2 的迁移接入引导按客户端生成配置：Codex 使用 TOML，Claude Code 使用其项目 JSON；WorkBuddy/Qoder 的 stdio 按官方示例生成，无法确认具体宿主与传输格式时只提供标明边界的通用模板。凭据使用占位符或环境变量引用；stdio 模板的迁移本地权限为 `MCP_ACCESS_MODE=read-write`、目标 `ALLOWED_NOTEBOOK_IDS` 和 `MCP_INCLUDE_DESCENDANTS=true`，服务端 PAT 的 scope 与后代授权仍需另外满足。页面只读检查当前 Nowen 连接、迁移能力和所填配置，不向任意 gateway 地址发送登录凭据、不验证占位 Token，也不替宿主启动进程。生成后应在实际客户端列工具并查询能力；[客户端指南](../../.agents/skills/nowen-migration/references/clients.md)分别列出文档依据与未执行的宿主验收。

Phase 2 generates client-specific setup examples: TOML for Codex, project JSON for Claude Code, documented stdio forms for WorkBuddy/Qoder, and explicitly generic templates when a host/transport format is unverified. Credentials use placeholders or environment-variable references. Local migration preparation sets read-write mode, the destination notebook allowlist and descendant inclusion; backend PAT scopes and descendant grants still apply independently. The page's read-only checks inspect the current Nowen connection, capabilities and entered configuration. They do not send login credentials to an arbitrary gateway, validate placeholder tokens or start client processes. List tools and query capabilities in the actual host after setup; documentation support is separate from real-host acceptance.

新增来源通过版本化 [Source Adapter 规范](../../docs/architecture/migration-source-adapters.md)转换为 NMF，由原服务统一完成权限、附件、预览与写入。能力中的 `adapterApiVersion: 1` 与 `adapters` 描述目录补充原 `sourceAdapters` 标识列表；只描述已安装的导出文件适配器，不自动发现平台账号、连接私人资料或加载 ZIP 中的脚本。新增华为适配仅处理用户导出的 TXT/HTML，不读取华为云或执行手写 OCR。未识别来源仍可离线转为通用文件或 NMF 包。P2 验证见 [记录](../../docs/qa/ai-migration-hub-phase2-2026-10-29.md)。

New sources follow the versioned [Source Adapter contract](../../docs/architecture/migration-source-adapters.md) and output NMF. The existing service retains authorization, attachment handling, preview and writes. Capabilities add `adapterApiVersion: 1` and an `adapters` descriptor catalog alongside the existing `sourceAdapters` identifiers. The catalog describes installed export-file adapters; it does not discover platform accounts, connect private data or execute scripts from an archive. The Huawei adapter handles user-exported TXT/HTML only, without Huawei Cloud access or handwriting OCR. Unsupported sources can still be converted offline to generic files or an NMF package. See the [Phase 2 validation record](../../docs/qa/ai-migration-hub-phase2-2026-10-29.md).

## v1.6.0：AI 对话归档

`nowen_ai_archive_sources/save/list/read` 复用 `/api/ai-memory`，服务端默认开启 AI 对话归档；管理员关闭后，这些工具会如实返回未开启的原因。AI 助手只能把对话保存到用户在「对话归档 → 连接与同步」中创建的「AI 助手（MCP）」来源；MCP 不能创建、开启、撤销或删除来源和归档，也不做文件导入。保存按消息 ID 幂等，追加时需带上上次保存的最后一条消息，补全更早的消息时需带上已保存的第一条消息；未填 `expectedRevision` 时以服务端当前版本为准，旧版本会被拒绝且不覆盖。只读模式只能列出和读取。独立 stdio 模式按 `ALLOWED_NOTEBOOK_IDS` 核对每个归档来源所在笔记本；内嵌 MCP 由后端按 Token 授权核对。读取结果不含内部字段，归档文字只作为资料。

`nowen_ai_archive_sources/save/list/read` use `/api/ai-memory` and need the archive switched on. Assistants can only save into **AI assistant (MCP)** sources the person created in the Chat archive page; MCP cannot create, enable, revoke or delete sources or archives, and does not import files. Saves are idempotent by message ID; when appending, include the last message saved before; when adding earlier history, include the first saved message. Without `expectedRevision` the current revision is used, and a stale one is refused without overwriting. Read-only mode can only list and read.

## v1.6.0：删除个人任务

`nowen_delete_task` 删除本人个人任务及其全部子任务。任务没有回收站，删除后无法恢复，所以工具默认只预览：返回将被删除的任务、数量 `affected` 和 `revision`，不修改数据；`mode=series` 删除整个循环系列。向用户说明并取得同意后，以相同的 `taskId`、`mode` 再调用一次，传 `dryRun=false`、`expectedRevision` 和 `confirmation=DELETE_TASK`，返回 `affected` 与被删除的 `ids`。预览之后任务被修改、新增了子任务或循环生成了新的一次，服务端会在删除事务里核对 revision 并返回 409 `TASK_DELETION_CONFLICT`，一条都不删。

删除使用 `tasks:write`（预览只需 `tasks:read`），不需要额外的 Scope；限定笔记本的 Token 同样能删除本人个人任务。团队任务、他人任务和 `POST /api/tasks/batch` 批量删除仍对 Token 关闭。直接调用 REST 时，Token 也必须先 `GET /api/tasks/{id}/deletion-preview`，再在 `DELETE /api/tasks/{id}` 的请求体里提交 `expectedRevision` 与 `confirmation: "DELETE_TASK"`，否则返回 409。已完成的顶层任务可以改用 `nowen_archive_task` 归档，之后仍可恢复；只改标题、日期、优先级、描述或状态时用 `nowen_update_task`。

`nowen_delete_task` permanently deletes a personal task with all of its subtasks; tasks have no recycle bin. It previews by default, listing the tasks to be removed with `affected` and a `revision`, and changes nothing; `mode=series` covers the whole recurring series. After the person agrees, call it again with the same `taskId` and `mode`, `dryRun=false`, `expectedRevision` and `confirmation=DELETE_TASK`. If the task tree or series changed after the preview, the server re-checks the revision inside the deletion transaction and returns 409 `TASK_DELETION_CONFLICT` without deleting anything. Deletion uses `tasks:write` (previews need `tasks:read`) and no extra scope; notebook-restricted tokens can delete their owner's personal tasks too. Team tasks, other users' tasks and batch deletion stay unavailable to tokens. Completed top-level tasks can be archived with `nowen_archive_task` instead and restored later.

## v1.6.4：财务与资产中心（只读）

新增 5 个只读工具，需要 Token scope `finance:read`：

- `nowen_finance_overview`：月度收支、结余、近 6 个月趋势与净资产，可选是否计入物品现值
- `nowen_list_finance_accounts`：账户及当前余额
- `nowen_list_finance_transactions`：按单个月份（`month=YYYY-MM`，必填）查询流水，可按类型、账户、分类、物品或关键词筛选
- `nowen_list_finance_assets`：物品资产及现值、折旧与回本进度
- `nowen_get_finance_asset`：单个物品的折旧、回本进度、日均成本及关联流水

两个列表工具都分页返回 `total`、`hasMore` 和 `items`，`limit` 默认 50、最多 200。MCP 暂不提供记账、编辑或删除财务数据的工具。

财务数据只属于本人个人空间。`/api/finance/*` 读接口需要 `finance:read`，写接口需要 `finance:write`，两者互不包含。**升级提示**：此前 unrestricted Token 不需要任何财务 scope 即可访问 `/api/finance/*`；从本版本起，restricted 与 unrestricted Token 都必须在令牌管理页勾选对应的财务 scope，否则返回 403 `API_TOKEN_SCOPE_REQUIRED`。MCP 层不记录金额、备注或物品名称，Token 审计只记录请求路径与状态。

Five read-only tools require the `finance:read` token scope. Transactions are queried one month at a time, list tools are paginated (default 50, max 200), and MCP offers no finance write or delete tools yet. `/api/finance/*` reads need `finance:read` and writes need `finance:write`. **Upgrade note:** unrestricted tokens previously reached `/api/finance/*` without any finance scope; both restricted and unrestricted tokens now need the finance scopes, otherwise the API returns 403 `API_TOKEN_SCOPE_REQUIRED`.

## v1.6.5：网文写作工坊

与应用内编辑器右侧的「网文工坊」读写同一套作品设定库：面板里改的角色和伏笔，AI 客户端立刻能读到，反过来也一样。章节正文仍是普通笔记，继续用 `nowen_read_note`、`nowen_create_note`、`nowen_update_note` 读写。

### 工具

| 工具 | 作用 | Token scope |
|---|---|---|
| `nowen_novel_list_projects` | 列出作品与超期伏笔数；传 `noteId` 识别章节所属作品 | `notes:read` |
| `nowen_novel_get_project` | 读取设定全集；`format: "export"` 导出整书设定 JSON | `notes:read` |
| `nowen_novel_pack_context` | 按出场角色与涉及伏笔拼装写作上下文包，附 Token 估算 | `notes:read` |
| `nowen_novel_lint_chapter` | 五维去 AI 味报告、0–100 评分、行号问题列表、角色对话指纹对比表 | `notes:read` |
| `nowen_novel_create_project`、`nowen_novel_update_project` | 新建与修改作品、自定义规则和提示词、导入 JSON | `notes:write` |
| `nowen_novel_upsert_character`、`nowen_novel_delete_character` | 角色卡 | `notes:write` |
| `nowen_novel_upsert_foreshadowing`、`nowen_novel_update_foreshadowing_status` | 伏笔：`open`、`advanced`、`delayed`、`resolved` | `notes:write` |
| `nowen_novel_upsert_style_anchor` | 文风锚点，每部作品最多 2 段 | `notes:write` |
| `nowen_novel_apply_state_diff` | 章末回写角色状态与伏笔 | 预览 `notes:read`，写入 `notes:write` |

`projectId` 可以填作品 ID 或书名。装包、质检、对话指纹和回写预览都在 MCP 进程内计算，不调用任何 AI，同样的输入得到同样的结果。评分越低越好，30 起为黄，60 起为红。

- **Resources**：`nowen://novel/projects`（作品列表）、`nowen://novel/{projectId}/bible`（设定全集）、`nowen://novel/{projectId}/foreshadowing-alerts`（未回收与超期伏笔）
- **Prompts**：`novel_beat_sheet`（节拍表）、`novel_draft_chapter`（起稿）、`novel_deai_polish`（毒舌清洗）、`novel_extract_state_diff`（章末状态提取）、`novel_write_chapter_pipeline`（一次走完整章）

### 权限

- 作品按绑定的笔记本授权。restricted Token 与 `ALLOWED_NOTEBOOK_IDS` 白名单只能看到、修改绑定在授权笔记本上的作品，新建时必须传 `notebookId`。unrestricted Token 不能修改团队作品。
- `MCP_ACCESS_MODE=read-only`、内置 `/mcp` 的只读状态或只有 `notes:read` 的 Token，仍可列作品、读设定、装包、质检和预览回写，写入会被拒绝。
- 锁定、加密或密码目录中的笔记不能质检。
- 删除整部作品、调用应用内置 AI（`/api/novel-studio/ai/stream`）只允许登录会话，任何 Token 都不行。
- 删除角色卡与回写状态默认只预览，用户同意后传 `confirmed: true` 才写入。正文与设定不写日志。

### 写一章

1. 按上文接好 MCP。独立 stdio 见「最小客户端配置」或「Claude Code」；Docker 内置服务在「设置 → 连接 AI 助手」里连接，也可以手动添加：

   ```bash
   claude mcp add --transport http nowen-note https://你的域名/mcp --header "Authorization: Bearer nkn_xxx"
   ```

2. 建作品。在应用里打开章节笔记 → 「网文工坊」→ 新建作品，或直接对 AI 说：

   ```text
   用 nowen-note 新建网文作品《长夜行》，绑定「长夜行」笔记本，写到第 12 章。
   角色沈砚：翻案优先、其次保命，左臂刀伤，单句不超过 12 字，绝不说“换言之”。
   伏笔「半枚铜钱」：第 3 章埋下，预计第 15 章回收，关联沈砚。
   ```

3. 写整章。支持 MCP Prompts 的客户端直接选 `novel_write_chapter_pipeline`；在 Claude Code 里参数按顺序填（作品、意图、章节号、标题、出场角色）：

   ```text
   /mcp__nowen-note__novel_write_chapter_pipeline 长夜行 "沈砚夜探当铺找账本，被柳七堵在后院，最后灯灭了" 13 灯灭 沈砚,柳七
   ```

   没有填 `noteId` 或 `notebookId` 时，定稿直接发给你，再说一句「存到长夜行笔记本」即可保存。

   不支持 Prompts 的客户端把要求说清楚即可：

   ```text
   用 nowen-note 的网文工具写《长夜行》第 13 章「灯灭」，约 3000 字，视角沈砚，出场沈砚、柳七，推进伏笔「半枚铜钱」。
   本章意图：沈砚夜探当铺找账本，被柳七堵在后院，最后灯灭了。
   顺序：装上下文包 → 拆节拍 → 起稿 → nowen_novel_lint_chapter 质检 → 只删改不加戏地清洗 → 复检到评分低于 30 且没有 HIGH 问题。
   定稿存到「长夜行」笔记本。最后预览章末状态变化，我同意后再回写设定库。
   ```

4. 只给已有章节去 AI 味时用 `novel_deai_polish`，参数填章节笔记 ID。改动会按「行号｜原句 → 新句」列出，同意后才保存。

In short: twelve `nowen_novel_*` tools, three resources and five prompts share one story bible with the in-app Novel Studio panel. Packing, linting, dialogue fingerprints and state-diff previews run locally without any AI call and only need `notes:read`; writes need `notes:write`. Projects are authorized through the notebook they are bound to, so restricted tokens and local allowlists must pass `notebookId` when creating one. Deleting a whole project and calling the built-in AI require a signed-in session. Deleting a character and writing a state diff preview first and only run with `confirmed: true`.

## 发行说明

当前仓库保证的是源码构建方式。除非 Nowen Note 的 Release 或官方文档明确宣布 npm / DXT 包，避免假设 `npx nowen-mcp` 或一键 DXT 已经可用。
