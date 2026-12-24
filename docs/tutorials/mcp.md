# MCP Server 安装与使用教程

> 通过 Model Context Protocol（MCP），让 Claude Code、Cursor、VS Code 等 AI 客户端在授权范围内搜索、读取和维护你的 Nowen Note 笔记。

[返回教程中心](./README.md) · [English](./mcp.en.md) · [MCP 包说明](../../packages/nowen-mcp/README.md)

## 先看结论

- MCP 功能仍然受支持，服务端代码位于 `packages/nowen-mcp/`。
- 包含内置 MCP 的新 Docker 镜像可在设置页开启固定 `/mcp` 地址，无需宿主机安装 Node.js 或 npm，参见 [Docker 内置 MCP](./docker-deploy.md#docker-内置-mcp包含此功能的新镜像)。旧镜像需升级。
- 以下**独立源码安装方式**需要 Node.js 24.22.1+（24.x LTS）、Git 和 npm，仍可继续使用。
- 不要直接照抄 `/path/to/...`。客户端配置中的脚本路径必须替换为你电脑上的**绝对路径**。
- 如果 Nowen Note 部署在 NAS 或其他服务器，`NOWEN_URL` 应填写该设备能从当前电脑访问的地址，例如 `http://192.168.1.20:3001`，而不是 `localhost`。
- 推荐使用独立的 restricted Personal API Token，不要把管理员密码写进 MCP 配置。

## 在 ChatGPT 网页版连接 Nowen Note

需要包含该功能的内置 MCP 服务、同域 Web 登录页和公网 HTTPS 地址。独立 stdio 与现有 Token 客户端保持原有用法。

1. 管理员在 Nowen Note 的「连接 AI 助手」中选择 ChatGPT，确认地址为 `https://你的域名/mcp`，启用服务。当前仅支持域名根路径。建议先用只读连接，服务写入开关会影响所有具备写权限的 MCP 连接。
2. 在 [ChatGPT 插件页](https://chatgpt.com/plugins) 点击「＋」，选择「添加自定义 MCP 服务器」，填入名称 Nowen Note 和上面的地址。选择 OAuth，如有注册方式选项，选动态客户端注册（DCR）。无需填写 Client ID、Secret 或个人 Token。入口受 [账号及工作区权限](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) 限制。
3. 在 Nowen Note 页面登录，核对账号并勾选笔记本。子笔记本需要单独选择。默认基础只读；按需单独勾选「扩展只读」与编辑权限。团队权限仍受当前成员角色和笔记本 ACL 限制。授权返回 ChatGPT 后，检查工具清单并完成创建。
4. 先试「请列出 Nowen Note 中我授权的笔记本」。确认范围后，再让 ChatGPT 将当前对话摘要保存到指定笔记本。连接本身不会自动归档聊天。
5. 要撤销时，在「连接 AI 助手」的「你的助手」中断开 ChatGPT (OAuth)。若要变更授权范围，断开后重新连接。

### 反向代理与 Cloudflare Access

反向代理应保留公开域名的 Host、Authorization 和上游的 WWW-Authenticate。以下路径需要能由 ChatGPT 服务端直接访问，不能返回额外登录页或人机验证。仅按实际需要配置精确路径，保留 Nowen Note 自身的鉴权。

| 请求 | 未携带登录凭证时的预期结果 |
| --- | --- |
| GET `/mcp` | 401，WWW-Authenticate 含 resource_metadata |
| GET `/.well-known/oauth-protected-resource/mcp` 和 `/.well-known/oauth-protected-resource` | JSON，resource 与公网 MCP 地址相同 |
| GET `/.well-known/oauth-authorization-server` | JSON，issuer 为公网 HTTPS 源，包含 S256 |
| POST `/oauth/register`、`/oauth/token`、`/oauth/revoke` | OAuth 协议响应，缺少必要参数时返回 400 |

浏览器需要能够打开 `/oauth/authorize`、`/mcp-consent` 和登录页面。浏览器端可以继续使用 Cloudflare Access。保留 `/api/*` 的保护，尤其是需要 Nowen Note 登录会话的 `/api/mcp/oauth/consent`。禁止把 Token 放入网址或代理日志。

当前支持 [OpenAI 官方的稳定回调](https://developers.openai.com/plugins/build/auth) `https://chatgpt.com/connector_platform_oauth_redirect`。如果出现旧回调地址，请刷新发现信息并重新创建连接。授权码 2 分钟内一次有效，访问令牌最长 1 小时，刷新令牌每次换新，整条授权最长 30 天。

## 在 Gemini 网页版连接 Nowen Note

需要支持 Gemini OAuth 的构建。在「连接 AI 助手」选择 Gemini，可查看回调配置是否就绪（不会显示真实回调 URI）。保持内置 MCP 已启用，公网地址为 `https://你的域名/mcp`。

1. 在 Gemini 网页版的「关联应用」添加自定义 MCP，输入 MCP 地址，点「复制重定向 URI」。
2. 管理员将复制到的正式 Google 回调完整设为服务器环境变量 `NOWEN_MCP_GEMINI_REDIRECT_URI`，并重新创建应用容器，保留原有数据挂载。只接受主机 `oauth-redirect.googleusercontent.com` 下单条 `/r/…` 或 `/a/…` 回调，不支持通配符。
3. 返回 Gemini 重新添加应用，使用动态客户端注册，不把个人令牌、Google API Key 或站点密码填入 OAuth Client ID / Secret。登录 Nowen Note 后，只选择要授权的测试笔记本，先验证只读。
4. 需要撤销时，在弄文笔记吊销该连接；移除环境变量也会阻止现有 Gemini 授权继续使用。ChatGPT 和个人令牌连接不受该开关影响。

参考 [Gemini 关联应用](https://support.google.com/gemini/answer/17209137) 和 [Google OAuth 接入规范](https://developers.google.com/connected-apps/mcp/oauth)。

### OAuth 的授权档位（v1.6.7）

| 档位 | 暴露工具 |
| --- | --- |
| 基础只读（默认） | 5：列笔记本、列笔记、读笔记、搜索、知识树 |
| 扩展只读（显式勾选） | 9：基础 5 项 + 笔记反链、读取块、搜索块、块反链 |
| 允许编辑 | 在对应只读档位再增加 5 个目录或笔记写入工具，分别为 10 或 14 个；受服务写入开关及当前笔记本 ACL 约束 |

已有授权和刷新令牌保持原档位，不会自动扩权。要开启扩展只读，请断开原连接并完成一次新的授权。扩展只读不允许附件/临时签名地址、全局标签计数、个人财务/任务、工作流或管理工具；也不新增删除或写入权限。目录变更仍要求预览、修订前置条件与确认。

### 怎么判断是否真正连接

个人 Token 快速连接会检查 MCP 握手、工具目录及 `nowen_list_notebooks`，显示协议版本与目录数量（目录数量不等于实际获授权的所有工具）。跨源检测由服务器内部完成，不证明公网反向代理或实际 AI 客户端可达。最终请在实际客户端新会话调用 `nowen_list_notebooks`；授权变更后重新连接并检查工具列表。错误阶段显示「协议握手 / 工具目录 / 笔记本授权」；诊断不会展示 Token、笔记内容或原始工具响应。

## 5 分钟快速接入

### 1. 确认 Nowen Note 可以访问

先在运行 AI 客户端的电脑浏览器中打开：

```text
http://你的服务器IP:3001
```

示例：

```text
http://192.168.1.20:3001
```

本机部署才使用：

```text
http://localhost:3001
```

如果浏览器都打不开，请先处理 Docker 端口、NAS 防火墙、反向代理或局域网访问问题，MCP 无法绕过网络连接问题。

### 2. 安装 Node.js 24.22.1+（24.x LTS） 和 Git

检查版本：

```bash
node --version
npm --version
git --version
```

`node --version` 应为 `v24.22.1` 或更高的 24.x LTS 版本。

### 3. 下载并构建 MCP Server

#### Windows PowerShell

```powershell
git clone https://github.com/cropflre/nowen-note.git
cd nowen-note\packages\nowen-mcp
npm install
npm run build
```

构建后应存在：

```text
nowen-note\packages\nowen-mcp\dist\scoped-entry.js
```

这是稳定启动器内部加载的构建产物，不要把它直接配置为客户端入口；客户端统一运行 `bin/nowen-mcp.mjs`。

检查文件：

```powershell
Test-Path .\dist\scoped-entry.js
```

返回 `True` 才表示构建产物存在。

#### macOS / Linux / WSL

```bash
git clone https://github.com/cropflre/nowen-note.git
cd nowen-note/packages/nowen-mcp
npm install
npm run build
```

检查文件：

```bash
test -f ./dist/scoped-entry.js && echo "MCP build OK"
```

> 安装只要求 `npm install` 和 `npm run build`。`npm test` 是开发验证步骤，不是用户安装的必要条件。

### 4. 创建 Personal API Token

进入 Nowen Note：

```text
设置 → 个人访问令牌 → 创建令牌
```

建议：

1. 为每个 AI 客户端创建独立 Token，例如“Claude Code”或“Cursor”。
2. 只开启实际需要的 scopes，例如 `notes:read`、`notes:write`。
3. 资源范围选择“限定笔记本”。
4. 每个笔记本设置“只读”或“读写”。
5. 按需开启“自动包含子笔记本”。
6. 设置合理过期时间，Token 泄露后立即撤销。

复制生成的 Token，例如：

```text
nkn_xxxxxxxxxxxxxxxxx
```

Token 通常只展示一次，请妥善保存。

### 5. 找到稳定启动器的绝对路径

#### Windows PowerShell

在 `packages/nowen-mcp` 目录执行：

```powershell
(Resolve-Path .\bin\nowen-mcp.mjs).Path
```

示例结果：

```text
C:\Users\YourName\nowen-note\packages\nowen-mcp\bin\nowen-mcp.mjs
```

写进 JSON 时，Windows 反斜杠需要写成双反斜杠：

```json
"C:\\Users\\YourName\\nowen-note\\packages\\nowen-mcp\\bin\\nowen-mcp.mjs"
```

#### macOS / Linux / WSL

```bash
realpath ./bin/nowen-mcp.mjs
```

示例结果：

```text
/home/yourname/nowen-note/packages/nowen-mcp/bin/nowen-mcp.mjs
```

Linux、macOS 和 WSL 路径必须以 `/` 开头。`home/yourname/...` 是相对路径，客户端可能会把它拼接到自身工作目录，导致 Node 在 launcher 执行前就报找不到模块。

然后选择下面对应的客户端配置。

---

## Claude Code

Claude Code 可以直接通过命令添加 stdio MCP Server。

### macOS / Linux / WSL

```bash
claude mcp add nowen-note --scope user \
  --env NOWEN_URL=http://192.168.1.20:3001 \
  --env NOWEN_API_TOKEN=nkn_xxx \
  -- node /home/yourname/nowen-note/packages/nowen-mcp/bin/nowen-mcp.mjs
```

### Windows PowerShell

```powershell
claude mcp add nowen-note --scope user `
  --env NOWEN_URL=http://192.168.1.20:3001 `
  --env NOWEN_API_TOKEN=nkn_xxx `
  -- node "C:\Users\YourName\nowen-note\packages\nowen-mcp\bin\nowen-mcp.mjs"
```

确认配置：

```bash
claude mcp get nowen-note
claude mcp list
```

修改配置后重新启动 Claude Code 会话。

官方参考：[Claude Code MCP](https://docs.anthropic.com/en/docs/claude-code/mcp)

---

## Cursor

Cursor 支持项目级和全局 MCP 配置：

- 项目级：项目目录下 `.cursor/mcp.json`
- 全局：`~/.cursor/mcp.json`

### macOS / Linux

```json
{
  "mcpServers": {
    "nowen-note": {
      "command": "node",
      "args": [
        "/home/yourname/nowen-note/packages/nowen-mcp/bin/nowen-mcp.mjs"
      ],
      "env": {
        "NOWEN_URL": "http://192.168.1.20:3001",
        "NOWEN_API_TOKEN": "nkn_xxx"
      }
    }
  }
}
```

### Windows

```json
{
  "mcpServers": {
    "nowen-note": {
      "command": "node",
      "args": [
        "C:\\Users\\YourName\\nowen-note\\packages\\nowen-mcp\\bin\\nowen-mcp.mjs"
      ],
      "env": {
        "NOWEN_URL": "http://192.168.1.20:3001",
        "NOWEN_API_TOKEN": "nkn_xxx"
      }
    }
  }
}
```

保存后完全退出并重新打开 Cursor，在 MCP 设置或 Available Tools 中确认 `nowen-note` 已启动。

官方参考：[Cursor MCP](https://docs.cursor.com/context/model-context-protocol)

---

## VS Code / GitHub Copilot

推荐使用命令面板：

```text
MCP: Add Server
```

也可以创建项目级配置：

```text
.vscode/mcp.json
```

VS Code 的顶层字段是 `servers`，不是 Cursor 的 `mcpServers`。

### macOS / Linux

```json
{
  "servers": {
    "nowen-note": {
      "type": "stdio",
      "command": "node",
      "args": [
        "/home/yourname/nowen-note/packages/nowen-mcp/bin/nowen-mcp.mjs"
      ],
      "env": {
        "NOWEN_URL": "http://192.168.1.20:3001",
        "NOWEN_API_TOKEN": "nkn_xxx"
      }
    }
  }
}
```

### Windows

```json
{
  "servers": {
    "nowen-note": {
      "type": "stdio",
      "command": "node",
      "args": [
        "C:\\Users\\YourName\\nowen-note\\packages\\nowen-mcp\\bin\\nowen-mcp.mjs"
      ],
      "env": {
        "NOWEN_URL": "http://192.168.1.20:3001",
        "NOWEN_API_TOKEN": "nkn_xxx"
      }
    }
  }
}
```

保存后运行：

```text
MCP: List Servers
```

选择 `nowen-note`，执行 Start 或 Restart；出现问题时选择 Show Output 查看日志。

不要把真实 Token 提交到公开仓库。个人使用优先放在 VS Code 用户级 MCP 配置中，团队配置可使用输入变量或环境变量。

官方参考：[VS Code MCP Server](https://code.visualstudio.com/docs/agent-customization/mcp-servers)

---

## Claude Desktop 与其他通用客户端

支持本地 stdio MCP 的客户端通常使用以下结构：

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

注意：

- 必须使用绝对路径。
- Linux、macOS 和 WSL 的绝对路径必须以 `/` 开头，不能写成 `home/user/...`。
- Windows JSON 路径中的 `\` 必须转义为 `\\`。
- 当前 Claude Desktop 更推荐通过 Settings → Extensions 安装 DXT 扩展；Nowen Note 目前仍以源码 stdio Server 为正式可用方式。使用 Claude Desktop 的本地开发者 MCP 配置时，请以客户端当前版本提供的入口为准。
- 远程 Connector 不能直接连接这个本地 stdio 脚本。支持 Streamable HTTP + Bearer Header 的客户端可连接 Docker 内置 `/mcp`，使用个人 API Token；独立 HTTP 网关仍使用独立网关密钥。ChatGPT 请使用[内置 OAuth 授权](#在-chatgpt-网页版连接-nowen-note)。

官方参考：[Claude Desktop local MCP](https://support.anthropic.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop)

---

## MCP 启动诊断

客户端应运行 `bin/nowen-mcp.mjs`，由它通过自身路径定位并加载内部的 `dist/scoped-entry.js`。即使构建入口缺失，启动器也能向 stderr 输出可操作的错误码、绝对入口路径、当前工作目录、Node.js 版本和修复建议。

所有普通诊断只写 stderr，stdout 始终保留给 MCP stdio 协议。长会话偶发退出时，可临时增加：

```json
"NOWEN_MCP_HEARTBEAT_MS": "300000"
```

默认不输出心跳。进程退出前会记录 `stdin_closed`、`shutdown_signal`、`uncaught_exception`、`unhandled_rejection` 或 `process_exit`，便于区分父进程关闭、系统信号和应用异常。
## 验证是否安装成功

重启客户端后，先确认工具列表中出现以下任意工具：

```text
nowen_list_notebooks
nowen_list_notes
nowen_read_note
nowen_search
```

然后让 AI 执行只读测试：

```text
请使用 Nowen Note MCP 列出我有权限访问的笔记本，不要修改任何内容。
```

继续测试搜索：

```text
请使用 Nowen Note MCP 搜索“测试”，只返回标题和所属笔记本。
```

最后再测试写入权限：

```text
请在“测试”笔记本创建一篇标题为“MCP 连接测试”的 Markdown 笔记，正文写入当前日期。
```

如果只读成功而写入失败，通常是 Token scope、笔记本资源权限或 `MCP_ACCESS_MODE` 限制导致，这属于正常的安全拦截。

---

## 更新 MCP Server

进入仓库目录：

```bash
git pull
cd packages/nowen-mcp
npm install
npm run build
```

然后完全重启 MCP 客户端，或在客户端中 Restart Server / Reset Cached Tools。

如果仓库移动到新目录，客户端配置中的绝对路径也必须同步修改。

---

## 环境变量

| 变量 | 说明 | 默认值 |
|---|---|---|
| `NOWEN_URL` | Nowen Note 服务地址 | `http://localhost:3001` |
| `NOWEN_API_TOKEN` | Personal API Token；配置后优先于用户名密码 | — |
| `NOWEN_USERNAME` | 兼容旧配置的登录用户名 | `admin` |
| `NOWEN_PASSWORD` | 兼容旧配置的登录密码 | `admin123` |
| `ALLOWED_NOTEBOOK_IDS` | MCP 实例侧笔记本白名单，逗号分隔；显式空值代表拒绝全部 | 未启用本地作用域 |
| `MCP_ACCESS_MODE` | `read-only` 或 `read-write` | `read-write` |
| `MCP_INCLUDE_DESCENDANTS` | 本地白名单是否包含全部子笔记本 | `false` |
| `NOWEN_MCP_HEARTBEAT_MS` | 可选 stderr 心跳间隔（毫秒），0/off 关闭 | `0` |

认证优先级：

1. `NOWEN_API_TOKEN`
2. `NOWEN_USERNAME` + `NOWEN_PASSWORD`

新安装应优先使用 `NOWEN_API_TOKEN`。用户名密码只用于兼容旧配置，不建议继续用于长期自动化。

---

## 推荐安全配置：restricted Token

服务端最终权限为：

```text
Token scopes ∩ Token 笔记本授权 ∩ 当前团队成员权限 ∩ 资源 ACL ∩ MCP 服务写入开关
```

restricted Token 即使被绕过 MCP 直接调用 REST API，也不能访问未授权笔记本。历史 Token 默认保持 `unrestricted`，兼容升级前行为。团队空间的授权规则见下一节。

最简配置：

```json
{
  "mcpServers": {
    "nowen-note": {
      "command": "node",
      "args": ["/absolute/path/to/nowen-note/packages/nowen-mcp/bin/nowen-mcp.mjs"],
      "env": {
        "NOWEN_URL": "http://192.168.1.20:3001",
        "NOWEN_API_TOKEN": "nkn_xxx"
      }
    }
  }
}
```

还可以叠加 MCP 本地白名单作为第二道限制：

```json
{
  "mcpServers": {
    "nowen-note": {
      "command": "node",
      "args": ["/absolute/path/to/nowen-note/packages/nowen-mcp/bin/nowen-mcp.mjs"],
      "env": {
        "NOWEN_URL": "http://192.168.1.20:3001",
        "NOWEN_API_TOKEN": "nkn_xxx",
        "ALLOWED_NOTEBOOK_IDS": "notebook-id-1,notebook-id-2",
        "MCP_ACCESS_MODE": "read-only",
        "MCP_INCLUDE_DESCENDANTS": "true"
      }
    }
  }
}
```

两层同时启用时，实际范围是服务端授权与本地白名单的交集。

详细设计参见：[MCP Token 笔记本资源授权](./mcp-token-resource-scope.md)。

---

## 团队空间授权（v1.6.0）

可以把自己有权访问的团队笔记本授权给 AI 助手，让它读取、搜索、新建和修改其中的笔记。团队笔记本默认不授权，必须由你主动勾选。

### 如何授权团队空间

1. 打开「设置 → 连接 AI 助手」，选择 AI 助手。
2. 在「选择 AI 助手可以访问的笔记」中：「个人空间」默认全选；「团队空间」下按团队列出笔记本，默认收起、不勾选。展开团队后勾选需要的笔记本，或勾选团队名称一次选中该团队全部笔记本。
3. 点击「连接」。系统自动创建受限 Token、保存所选笔记本，并实际调用 `nowen_list_notebooks` 检测连接；创建或检测失败时显示错误，不会显示“准备好了”。

勾选了团队笔记本时，界面会提示：“AI 助手将可以访问你选中的团队笔记。请确认团队内容允许接入该助手。”请先确认团队允许接入该助手。

### 只读与读写

- 每个笔记本旁显示「可编辑」或「只读」，依据是你此刻在该团队中的角色和该目录的权限。
- 团队 owner、admin、editor 可以授予读写；commenter、viewer 只能授予只读，服务端会拒绝为只读成员创建写入授权。
- 所选笔记本全部只读时，界面显示「只读连接」，Token 不申请写入范围，AI 只能查看。
- 对可编辑笔记本只授予只读、自动包含子笔记本、目录结构写入（`notebooks:write`）等高级设置，请在「设置 → 连接 AI 助手 → 开发者访问令牌」中创建或编辑令牌。快速连接不会授予目录结构写入。

### 权限如何计算

```text
最终权限 = Token scopes ∩ Token 笔记本授权 ∩ 当前团队成员权限 ∩ 资源 ACL ∩ MCP 服务写入开关
```

- 团队成员身份和角色在**每次请求**时重新校验，不只在创建令牌时检查。
- 系统管理员身份、工作区所有者字段、笔记作者字段、笔记本单独共享，都不能代替团队成员身份。
- 历史 `unrestricted` Token 不会因为升级获得团队目录写入等新能力；团队授权只对显式勾选了团队笔记本的 restricted Token 生效。
- Token 不能管理团队成员、角色、邀请、分享或服务器配置，也不能创建、扩展或修改自己的授权。

### 团队成员变化如何影响 Token

| 变化 | 下一次请求起的效果 |
|---|---|
| 被移出团队 | 该团队的笔记本从笔记本列表、笔记列表、搜索和知识树中消失，读写都被拒绝；个人空间授权不受影响 |
| 降为 viewer / commenter | 只能读取，所有写入被拒绝，即使令牌里保存的是读写授权 |
| 重新加入或升级角色 | 原授权按新角色重新生效，但不会超过当初授予的级别 |
| 笔记本被删除或移出授权 | 立即拒绝访问 |
| Token 吊销、过期或删除 | 立即返回 401，已配置的 AI 客户端连接同时失效 |

### MCP 工具如何区分空间

- `nowen_list_notebooks` 返回 `notebookId`、`notebookName`、`workspaceId`（个人空间为 `personal`，团队为工作区 ID，他人共享给你的为 `null`）、`workspaceName`、`permission`（`read` / `write`）、`parentId` 和 `noteCount`。个人空间和团队中可能有同名笔记本，请用 `notebookId` 和 `workspaceId` 区分。
- `nowen_list_notes`、`nowen_search` 不指定空间时只在已授权笔记本内工作；可选的 `workspaceId` 用于限定某个空间。旧的调用方式不变。
- `nowen_get_knowledge_tree`：连接只覆盖一个空间时可以省略 `workspaceId`；覆盖多个空间时必须指定，否则工具会列出可选空间，要求 AI 明确选择。
- 目录写入工具（`nowen_preview_knowledge_tree_change`、`nowen_apply_knowledge_tree_change`）处理团队目录时要传 `workspaceId`，仍然需要预览、版本前置条件和确认词；不能跨空间移动；团队中移动和移入回收站默认只有团队管理员可以执行。
- 任务、自动化、个人网盘、迁移等工具仍只支持个人空间。

### AI 无法访问团队笔记时怎么排查

1. 确认在「连接 AI 助手」或开发者令牌页勾选了该团队笔记本。子笔记本需要单独勾选，或在开发者令牌页开启“自动包含子笔记本”。
2. 确认你仍是该团队成员；写入需要 editor 及以上角色。
3. 让 AI 调用 `nowen_list_notebooks`，查看该笔记本的 `workspaceId` 和 `permission`。
4. 直接建在团队根目录下的文档不属于任何笔记本，暂时不能授权给 AI，请先移入某个团队笔记本。
5. 目录操作返回 `MCP_TREE_VERSION_CONFLICT`：重新预览后再执行；如果目录里有未授权的子目录，需要一并授权。
6. 返回 `API_TOKEN_CROSS_SPACE_DENIED`：AI 尝试跨空间创建或移动内容，请在同一空间内操作。
7. 管理员可以在审计日志中查看 `api_token_request` 事件，其中记录 Token ID、操作、涉及的空间（`spaces`）和结果（`allowed` / `failed` / `denied`）。

### 撤销与安全

- 在「连接 AI 助手 → 你的助手」点「断开」，或在开发者令牌页吊销，立即生效。
- 团队管理员发现某个成员的 AI 访问不合适时，移除该成员或降低其角色，即可立即收回其 Token 的团队权限。
- 审计日志不记录 Token 明文、查询内容和笔记正文。

---

## 可用工具

### 笔记本

| 工具 | 说明 |
|---|---|
| `nowen_list_notebooks` | 列出当前 Token 可以访问的笔记本，含所属空间（`workspaceId` / `workspaceName`）和读写权限 |
| `nowen_create_notebook` | 创建笔记本；restricted 模式下需拥有目标父笔记本写权限 |

### 笔记与搜索

| 工具 | 说明 |
|---|---|
| `nowen_list_notes` | 列出授权范围内的笔记；可选 `workspaceId` 限定空间 |
| `nowen_read_note` | 读取笔记，服务端根据 `noteId` 校验资源范围 |
| `nowen_create_note` | 在拥有写权限的笔记本创建笔记 |
| `nowen_update_note` | 更新授权范围内笔记 |
| `nowen_delete_note` | 删除授权范围内笔记 |
| `nowen_search` | 全文搜索，结果自动限定在授权范围内（含已授权的团队笔记本）；可选 `workspaceId` 限定空间 |

### 附件与标签

| 工具 | 说明 |
|---|---|
| `nowen_upload_attachment` | restricted 模式必须绑定到有写权限的笔记 |
| `nowen_list_attachments` | 只返回授权笔记本中的附件 |
| `nowen_attach_to_note` | 将附件插入有写权限的 Markdown 笔记 |
| `nowen_list_tags` | restricted Token 只返回授权笔记关联的标签 |
| `nowen_manage_tags` | 只允许修改授权范围内笔记的标签关联 |

### AI 与知识库

| 工具 | 说明 |
|---|---|
| `nowen_ai_ask` | 按指定笔记本进行知识库问答 |
| `nowen_ai_process` | AI 处理调用方直接提供的文本 |
| `nowen_knowledge_stats` | 未限定到笔记本的全局统计在本地 scoped 模式下默认拒绝 |

restricted Token 调用知识库问答时必须指定笔记本：

```text
nowen_ai_ask({
  question: "总结该知识库的投资策略",
  notebookId: "investment-notebook-id",
  includeChildren: true
})
```

---

## 常见问题

### 客户端提示找不到 `node`

在客户端自身的终端环境检查：

```bash
node --version
```

如果终端可以运行但 GUI 客户端找不到，使用 Node 可执行文件的绝对路径作为 `command`，然后重启客户端。

Windows 查找路径：

```powershell
(Get-Command node).Source
```

macOS / Linux：

```bash
which node
```

### 提示找不到 `bin/nowen-mcp.mjs`

重新构建：

```bash
cd packages/nowen-mcp
npm install
npm run build
```

确认配置使用的是绝对路径，并检查仓库是否被移动或删除。

### `NOWEN_URL` 连接失败

- MCP 与 Nowen Note 在同一台电脑：使用 `http://localhost:3001`。
- Nowen Note 在 NAS：使用 `http://NAS局域网IP:3001`。
- 使用 HTTPS 反向代理：填写完整公网地址，例如 `https://note.example.com`。
- 先在运行客户端的电脑浏览器中验证该地址。

### 返回 401 或 403

- 401：Token 错误、过期或已撤销。
- 403：Token scope、用户 ACL、笔记本资源授权或本地 MCP 白名单拒绝了请求。
- 不要为了绕过 403 改用管理员密码；应修正最小权限配置。

### 所有笔记本请求都被拒绝

检查：

1. restricted Token 是否至少授权了一个笔记本；
2. 是否误配置了空的 `ALLOWED_NOTEBOOK_IDS`；
3. Token 是否拥有 `notes:read` 等必要 scope；
4. 当前用户本身是否拥有该笔记本权限。

restricted Token 和显式空白名单都采用 fail-closed 设计。

### 读操作成功但写操作被拒绝

需要同时满足：

- 用户本人对该笔记本具有写权限；
- Token 包含写 scope，例如 `notes:write`；
- Token 对该笔记本设置为“读写”；
- 本地 MCP 未设置 `MCP_ACCESS_MODE=read-only`。

### 子笔记本没有显示

服务端 Token 授权中开启“自动包含子笔记本”。如果还使用本地白名单，同时设置：

```env
MCP_INCLUDE_DESCENDANTS=true
```

### 工具没有出现

1. 重新运行 `npm run build`；
2. 完全退出并重启客户端；
3. 在客户端中 Restart Server；
4. VS Code 可执行 `MCP: Reset Cached Tools`；
5. 查看 MCP 日志中的脚本路径、Node、网络和认证错误。

### 运行脚本后终端没有输出

直接执行：

```bash
node /absolute/path/to/nowen-note/packages/nowen-mcp/bin/nowen-mcp.mjs
```

stdio MCP Server 正常情况下会等待客户端输入，可能没有任何提示并保持运行。这说明脚本至少能够启动；按 `Ctrl+C` 退出即可。

---

## 安全说明

- 本地 MCP Server 与普通本地程序一样，以当前用户权限运行，只从官方仓库获取代码。
- Token 会出现在客户端配置中，不要把包含 Token 的 `.cursor/mcp.json`、`.vscode/mcp.json` 或其他配置提交到公开仓库。
- 优先使用只读 Token 验证连接，再按需要增加写权限。
- 每个 Agent 使用独立 Token，方便撤销和审计。
- 对外网开放 Nowen Note 时配置 HTTPS、强密码、备份和最小 CORS 范围。

## 下一步

- [MCP Token 笔记本资源授权](./mcp-token-resource-scope.md)
- [OpenAPI 接入指南](./api.md)
- [SDK 使用教程](./sdk.md)
- [CLI 使用教程](./cli.md)

## 通过 MCP 管理个人任务（v1.5.1）

新的个人任务工具可使用长期访问令牌：

- `tasks:read`：`nowen_list_tasks`、`nowen_get_task`、`nowen_get_task_summary`、`nowen_list_task_reminders`，以及 `nowen_delete_task` 的预览。
- `tasks:write`：创建/更新任务与子任务、完成任务、`nowen_create_task_reminder`，以及确认后用 `nowen_delete_task` 删除任务。删除不需要额外的 Scope。
- 推荐为外部 Agent 单独创建令牌，选择「限定笔记本」模式也能访问**本人个人任务**（包括删除）；任务授权与笔记本白名单相互独立。
- 当前令牌无法通过任务 API 访问共享工作区，且明确禁止批量操作与跨工作区移动；删除只能逐个进行，而且必须先预览。
- MCP 的写入工具应由客户端获取用户确认；服务端继续执行令牌 Scope 与任务归属检查。

例如问 Agent：“列出今天的个人待办，并统计逾期任务。”确认授权后，工具会查询 Nowen Note 服务端的真实任务数据。

创建含提醒的任务时，先调用 `nowen_create_task` 或 `nowen_create_subtask`，传入 `dueDate: "2026-10-21"` 和可选的 `dueAt: "2026-10-21T09:30"`；再以返回的任务 ID 调用 `nowen_create_task_reminder`。例如提前 30 分钟、UTC+8 用户使用 `offsetMinutes: 30, timezoneOffsetMinutes: -480`（与 JS `getTimezoneOffset()` 符号一致，按截止日期的时区计算）。这两次写入分别返回结果；提醒失败时保留已建任务，可单独重试提醒，不要重复建任务。设备仍需授予通知权限。

任务与笔记读取结果中的 `createdAt` / `updatedAt` 等数据库 UTC 时间带有明确的 `Z` 后缀，例如 `01:30Z` 对应北京时间 `09:30`。`dueDate` 是本地日期，`dueAt` 是不带时区的本地截止时间，不进行 UTC 平移；`nowen_update_task` 支持修改 `dueAt`，传 `null` 可清除具体时间。

建错或重复的任务用 `nowen_delete_task` 删除（v1.6.0）。任务没有回收站，删除后无法恢复，所以分两步：

1. 先只传 `taskId`（可选 `mode`）。工具返回预览：将被删除的任务及其全部子任务、数量 `affected` 和 `revision`，不修改任何数据。`mode: "series"` 删除整个循环系列；默认的 `single` 删除一个未完成的循环任务时，可能按规则生成下一次。
2. 向用户说明预览内容并取得同意后，以相同的 `taskId` 和 `mode` 再调用一次，传 `dryRun: false`、`expectedRevision`（预览返回的 `revision`）和 `confirmation: "DELETE_TASK"`。返回 `affected` 和被删除的 `ids`。

预览之后任务被修改、多了子任务或循环生成了新的一次，服务端返回 409 `TASK_DELETION_CONFLICT`，一条都不删，需要重新预览。直接调用 REST 时，令牌同样必须先请求 `GET /api/tasks/{id}/deletion-preview`，再在 `DELETE /api/tasks/{id}` 的请求体里提交 `expectedRevision` 与 `confirmation: "DELETE_TASK"`。已完成的顶层任务也可以改用 `nowen_archive_task` 归档，之后仍可恢复；只改标题、日期、优先级、描述或状态时用 `nowen_update_task`，它不会改动空间、项目或父子关系。

早晚计划 / 任务到点 Webhook：在「设置 → 自动化 → 每日任务简报」配置时间、时区并绑定 HTTPS URL，具体参见 [Task Digest 示例插件](../../examples/plugins/task-digest/README.md)。

