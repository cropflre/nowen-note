<div align="center">
  <img src="./docs/assets/nowen-note-icon.png" alt="Nowen Note" width="104" />
  <h1>Nowen Note（弄文笔记）</h1>
  <p><strong>开源、自托管、离线优先的全能个人与团队数字工作台</strong></p>
  <p>
    <strong>双引擎编辑 · 原生 Office（Word / Excel / PPT）· 记账与物品资产 · AI 全文档副驾 · 任务与每日记录</strong><br />
    装进你自己的 Docker 或 NAS，告别五六个付费 App，数据 100% 归你掌控
  </p>
  <p>
    <a href="./README.en.md">English</a> ·
    <a href="https://nowen.cn/">官方网站</a> ·
    <a href="https://note.nowen.cn/">在线体验</a> ·
    <a href="https://nowen.cn/#/note/download">下载中心</a> ·
    <a href="https://github.com/cropflre/nowen-note/releases/latest">客户端 / NAS 包</a> ·
    <a href="./docs/tutorials/README.md">教程中心</a> ·
    <a href="./docs/tutorials/mcp.md">MCP 接入</a> ·
    <a href="./.agents/skills/">AI Skills</a> ·
    <a href="https://github.com/cropflre/nowen-note/blob/v1.6.7/CHANGELOG.md">更新日志</a>
  </p>
</div>

<div align="center">

[![GitHub Stars](https://img.shields.io/github/stars/cropflre/nowen-note?style=flat&logo=github)](https://github.com/cropflre/nowen-note/stargazers)
[![GitHub Release](https://img.shields.io/github/v/release/cropflre/nowen-note?display_name=tag&sort=semver)](https://github.com/cropflre/nowen-note/releases/latest)
[![Docker Pulls](https://img.shields.io/docker/pulls/cropflre/nowen-note?logo=docker&logoColor=white)](https://hub.docker.com/r/cropflre/nowen-note)
[![v1.6.7 开源许可 · AGPLv3](https://img.shields.io/badge/v1.6.7-AGPLv3-blue.svg)](https://github.com/cropflre/nowen-note/blob/v1.6.7/LICENSE)
[![商业许可](https://img.shields.io/badge/License-Commercial-orange.svg)](https://github.com/cropflre/nowen-note/blob/v1.6.7/COMMERCIAL.md)
[![Node.js 24.22.1+（24.x LTS）](https://img.shields.io/badge/Node.js-24.22.1%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose%20v2-2496ED?logo=docker&logoColor=white)](./docker-compose.yml)

</div>

> **最新稳定版：v1.6.7** · [下载](https://github.com/cropflre/nowen-note/releases/tag/v1.6.7) · [对应完整源码](https://github.com/cropflre/nowen-note/tree/v1.6.7)。本页介绍正式发布版本；如需构建，请使用对应标签，不要将 main 当前快照视为 1.6.7。

> **一句话定位**：Nowen Note（v1.6.7）不只是编辑器，而是一套**数据真正属于你**的全能工作台——一棵知识树装下 **富文本、Markdown、Word / Excel / PPT、思维导图**，内置 **财务记账与实物资产中心**、**全文档 AI 写作副驾**、**RAG 问答** 与 **MCP Server**，支持 Docker 与 **飞牛 NAS（fnOS）/ 绿联 NAS（UGOS / UGOS Pro）** 私有部署，Web、桌面端（Win / macOS / Linux）、Android 与鸿蒙离线可用。

<p align="center">
  <img src="./docs/screenshots/v1.6.3/03-桌面端-中文/00-笔记编辑.png" alt="Nowen Note 桌面笔记编辑器与知识树" width="92%" />
</p>

<div align="center">
  <p>
    <strong>30 秒体验</strong>：访问 <a href="https://note.nowen.cn/">在线演示站</a>（账号 <code>demo</code> / 密码 <code>demo123456</code>）或执行 <code>git clone --branch v1.6.7 https://github.com/cropflre/nowen-note.git &amp;&amp; cd nowen-note &amp;&amp; docker compose up -d</code>
  </p>
</div>

---

## 为什么选择 Nowen Note

| 你痛恨的现状 | Nowen Note（v1.6.7）的解法 |
| --- | --- |
| **Markdown、富文本、Office 分散在四五个软件** | **一棵知识树 + 全能编辑器 + 原生 Office**：Tiptap 3 富文本与 CodeMirror 6 Markdown 自由互转（超长文三层虚拟分段秒开），**Word（DOCX）、Excel（XLSX）、PPT（PPTX）、TXT 与思维导图**直接拖入目录树在线编辑、导入导出与分享；PPT 还支持 Markdown 大纲一键生成。 |
| **记账只看花了多少，算不清物品值不值** | **全新「财务与资产中心」**：现金流记账（收支 / 转账 / 多账户余额校准 / 月预算 / CSV 导出）+ **我的物品（实物资产追踪）**，自动算持有天数、折旧估值、回本进度与**日均使用成本**；大额支出可一键入库物品，闲置卖出自动记入回血收入，支持一键隐私脱敏。 |
| **AI 助手只会聊天，无法真正融入写作与数据** | **全文档 AI 写作副驾 + 隐私 RAG + MCP Server**：AI 副驾覆盖全文档类型并支持修改审核；本地检索片段再提问（兼容 Ollama）；原生 MCP Server 现已扩展支持**多文档、思维导图与 Excel 增删改查**，直接连 Claude Code / Cursor / VS Code。 |
| **云端订阅贵、断网不能写、界面千篇一律** | **100% 自托管 + 真·离线优先 + 灵动磨砂 Bento UI**：Docker / 飞牛 fnOS / 绿联 UGOS 一键部署，断网照常读写并带同步回执；v1.6.3 全站焕新灵动磨砂 Bento 风格，**全部 15 个侧边栏入口支持自由显隐与拖拽排序**，手机端支持「精简模式」一键切换。 |

## 界面预览

以下是 Nowen Note v1.6.3 分支的界面实拍。[查看完整截图集（70 张，中英双版）](./docs/screenshots/v1.6.3/)

### 桌面端

| 每日记录 | 财务与资产 |
| :---: | :---: |
| ![每日记录](./docs/screenshots/v1.6.3/03-桌面端-中文/06-日记.png) | ![财务与资产](./docs/screenshots/v1.6.3/03-桌面端-中文/11-财务.png) |

| 思维导图 | AI 知识问答 |
| :---: | :---: |
| ![思维导图](./docs/screenshots/v1.6.3/03-桌面端-中文/08-思维导图.png) | ![AI 知识问答](./docs/screenshots/v1.6.3/03-桌面端-中文/09-AI知识问答.png) |

### 移动端

| 笔记列表 | 笔记阅读 | 侧栏导航 |
| :---: | :---: | :---: |
| ![笔记列表](./docs/screenshots/v1.6.3/04-移动端-中文/00-笔记列表.png) | ![笔记阅读](./docs/screenshots/v1.6.3/04-移动端-中文/00b-笔记阅读.png) | ![侧栏导航](./docs/screenshots/v1.6.3/04-移动端-中文/14-侧栏导航.png) |

### 移动端精简模式

| 笔记列表 | 笔记阅读 | 目录 | 更多功能 |
| :---: | :---: | :---: | :---: |
| ![笔记列表](./docs/screenshots/v1.6.3/05-移动端-精简模式/01-笔记列表.png) | ![笔记阅读](./docs/screenshots/v1.6.3/05-移动端-精简模式/02-笔记阅读.png) | ![目录](./docs/screenshots/v1.6.3/05-移动端-精简模式/03-目录.png) | ![更多功能](./docs/screenshots/v1.6.3/05-移动端-精简模式/04-更多.png) |

## 官网与在线体验

- 官方网站：<https://nowen.cn/>
- Nowen Note 产品介绍：<https://nowen.cn/#/note>
- 多平台下载中心：<https://nowen.cn/#/note/download>
- 使用教程与帮助中心：<https://nowen.cn/#/note/tutorials>
- 在线体验：<https://note.nowen.cn/>
- 账号：`demo` / 密码：`demo123456`

> 演示账号仅用于体验，数据可能被定期重置。请勿存放敏感或重要内容。

## 快速部署

### Docker Compose（推荐）

要求已安装 Docker Engine 与 Docker Compose v2。

```bash
git clone --branch v1.6.7 https://github.com/cropflre/nowen-note.git
cd nowen-note
docker compose up -d
```

打开 `http://<服务器IP>:3001`。

默认管理员账号：

```text
用户名：admin
密码：admin123
```

> 首次登录后请立即修改默认密码。公网部署还应配置 HTTPS、备份、正确的公开访问地址，并按需收紧 CORS。

### Cloudflare Workers 免费一键部署（无需服务器，实验性）

没有服务器或 NAS？可直接免费部署到 **Cloudflare Workers Free + 免费 SQLite Durable Objects**（无需绑卡、无需独立域名）：

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cropflre/nowen-note/tree/v1.6.7/deploy/cloudflare)

1. 点击上方按钮并登录免费的 Cloudflare 账号（按提示授权 GitHub）。
2. 在 `ADMIN_PASSWORD` 中填写管理员 `admin` 的初始密码（至少 8 位）。
3. 点击部署，等待 1～3 分钟后打开生成的 `*.workers.dev` 地址，使用 `admin` 和刚才设置的密码登录。

- **完整傻瓜式教程 & AI Agent 一键安装提示词**：[docs/tutorials/cloudflare-deploy.md](./docs/tutorials/cloudflare-deploy.md)
- **部署配置与限制详情**：[deploy/cloudflare/README.md](./deploy/cloudflare/README.md)（支持笔记、笔记本、标签、知识树、搜索与 900 MB 上限保护的 SQLite 附件；实时协作、插件、任务提醒、完整跨设备同步、备份恢复与 AI 请使用上方 Docker 完整版）

### 绿联 NAS / 飞牛 NAS 远程连接登录

Nowen Note 支持部署在 **绿联 NAS（UGOS / UGOS Pro）** 与 **飞牛 NAS（fnOS）** 上。v1.6.7 提供 AMD64 / ARM64 通用 Docker `.fpk`；绿联 NAS 使用 Docker Compose 部署，本次没有独立 `.upk` 或飞牛原生 FPK。

部署并启动服务后：

- 局域网访问：浏览器打开 `http://<NAS局域网IP>:3001`。
- 远程访问：在 Web、桌面端或 Android 客户端中填写 NAS 的公网域名、IPv4 或 IPv6 服务地址并登录。
- 公网使用建议配置 HTTPS 反向代理，不建议直接暴露未加密的 HTTP 服务。

查看各平台安装包：[GitHub Releases](https://github.com/cropflre/nowen-note/releases)。

查看运行状态和日志：

```bash
docker compose ps
docker compose logs -f --tail=200 nowen-note
```

### HTTPS 部署（可选）

已有 Nginx、Lucky 或 NAS 反代的用户可继续复用现有入口。新部署可使用配套的 Caddy 模板自动申请和续期证书，需要 Docker Compose **2.24.4+**、正确解析的公网域名及可达的 80/443 端口。

在 `.env` 中设置 `NOWEN_DOMAIN=note.example.com`，然后执行：

```bash
docker compose -f docker-compose.yml -f docker-compose.https.yml config --quiet
docker compose -f docker-compose.yml -f docker-compose.https.yml up -d
```

访问 `https://note.example.com`。此模板取消主应用的 3001 宿主机映射，自动设置公开分享地址，并持久化 Caddy 证书。后续管理命令也需同时指定这两个文件。

已有实例请保持原 Compose 项目名和数据挂载，先备份再切换；HTTPS 就绪后，客户端改用域名地址。详见 [HTTPS 部署与验收](./docs/https-deployment.md)。

### 从旧版本升级

升级前先在管理后台创建完整备份，并确认数据库与附件目录已经持久化。

如需固定到 v1.6.7，请在 Compose 的 `.env` 文件中设置 `NOWEN_IMAGE_TAG=v1.6.7`，再执行以下命令。镜像标签可在 [Docker Hub](https://hub.docker.com/r/cropflre/nowen-note/tags) 查看。

```bash
docker compose pull
docker compose up -d
```

> [!IMPORTANT]
> **升级前请先完成完整备份，确认数据库与附件已持久化。** Docker / NAS 用户建议保留独立备份；镜像回滚不会还原数据库。版本详情见 [更新日志](https://github.com/cropflre/nowen-note/blob/v1.6.7/CHANGELOG.md) 与 [公开 Releases](https://github.com/cropflre/nowen-note/releases)。

### Docker 在线升级（可选）

在线升级仅支持仓库内的官方 [`docker-compose.yml`](./docker-compose.yml)，且默认关闭。主应用容器不会挂载 Docker Socket；只有独立、内网隔离并受限运行的 updater 容器拥有 Docker Engine 权限。

```bash
cp .env.example .env
printf '\nNOWEN_UPDATER_TOKEN=%s\n' "$(openssl rand -hex 32)" >> .env
NOWEN_IMAGE_TAG=v1.6.7 docker compose --profile updater up -d
```

启用后，管理员可在「设置 → 关于 → 版本信息」执行升级前检查、完整备份、升级、健康验证和失败回滚。

完整说明见 [Docker 在线升级与恢复](./docs/docker-online-update.md)。

### 仅运行主应用

```bash
docker run -d \
  --name nowen-note \
  --restart unless-stopped \
  -p 3001:3001 \
  -e TZ=Asia/Shanghai \
  -v /opt/nowen-note/data:/app/data \
  cropflre/nowen-note:v1.6.7
```

## 核心能力全景（v1.6.7）

| 模块 | 核心能力 |
| --- | --- |
| **统一知识树与原生 Office** | 文件夹、富文本、Markdown、**Word（DOCX）、Excel（XLSX / 在线工作簿）、PPT（PPTX）、TXT 与思维导图**混合组织；支持根目录直建、无限层级、拖拽排序与导入导出，PPT 支持 Markdown 一键生成，Excel 支持 Sync V2 与只读分享。 |
| **双引擎极速编辑** | Tiptap 3 富文本 + CodeMirror 6 Markdown 双编辑器随时互转；**超长富文本三层虚拟分段渲染与单章编辑**；实时预览与分屏、大纲、表格、代码块、KaTeX、Mermaid、脚注、Callout、划词批注、图片编辑、阅读位置恢复与版本历史。 |
| **财务与资产中心** | 支出 / 收入 / 转账 / 余额校准 3 秒记账，多资金账户自动核算净额，支持月度预算与 CSV 导出；**我的物品（实物资产）**自动计算持有天数、折旧估值、回本进度与日均使用成本，打通「大额支出入库物品」与「闲置卖出自动回血入账」闭环，支持一键隐私脱敏。 |
| **全文档 AI 与 MCP 生态** | **全文档 AI 写作副驾**（续写、润色、翻译、总结、修改审核）；兼容 OpenAI / 通义千问 / Gemini / DeepSeek / 豆包 / Ollama；支持本地隐私 RAG 问答、AI 快记与 AI 对话归档；**MCP Server 覆盖多文档类型、思维导图、Excel、任务、文件与自动化**（直连 Claude Code / Cursor / VS Code）。 |
| **灵动 UI 与个性定制** | 全站统一升级为**灵动磨砂 Bento 风格**（深浅双主题）；**全部 15 个侧边栏入口支持自由显示/隐藏与拖拽排序**（随账号云端同步）；提供桌面布局切换（标准 / 三栏 / 专注）与移动端「精简模式」。 |
| **任务中心与每日记录** | 树形任务、列表 / 看板 / 日历 / 甘特图 / 时间块、依赖、循环、提醒、模板、My Day、Inbox、习惯打卡、AI 生成任务与 Excel/Markdown 报表导出；每日记录整合瞬间说说、日历、加密日记与 AI 周月报。 |
| **知识组织与检索** | 彩色标签、收藏、置顶、权限感知全文搜索、当前目录搜索、文内查找替换、双向链接、块引用、反向链接与知识图谱。 |
| **协作、权限与分享** | Yjs + WebSocket 多人实时协作、团队空间成员邀请与用户组授权、@提及、目录级 ACL、文件夹密码锁、受限模式、分享密码与有效期、访客评论及公开知识空间。 |
| **文件中心与图床** | 资源管理器式文件夹导航、瀑布流、标签、智能文件夹、跨页多选与批量操作、文件回收站（保护被引用文件）、远程图片本地化、AI 文件整理；支持本地磁盘与 S3 / Cloudflare R2 / MinIO 对象存储。 |
| **可靠同步与离线工作区** | Yjs 持久化确认、逐笔记同步回执、未确认修改补传、草稿恢复与离线工作区；支持电脑与手机双向增量同步、损坏附件校验恢复与自定义应用时区同步。 |
| **导入迁移与安全备份** | 支持 Markdown、Word、网页 URL、微信公众号、SingleFile HTML、Notion / 思源 / Obsidian / Logseq / 小米笔记导入；内置本地自动备份、ZIP 校验恢复、邮件备份、加密 WebDAV 备份、2FA 两步验证（按设备复用会话）、登录历史与 Docker 在线升级回滚。 |
| **全端访问与开放能力** | Web、Electron（Win / macOS / Linux）、Android、iOS 工程、HarmonyOS 工程，支持 Docker 与绿联 UGOS / 飞牛 fnOS 私有部署及应用内热更新；开放 OpenAPI 3.0、TypeScript SDK、CLI、Webhook、扩展中心、个人应用工坊与浏览器剪藏扩展。 |

## AI 问答隐私与 MCP 接入

### 1. RAG 隐私边界：不把全部笔记发送给大模型

Nowen Note 的知识库问答采用 RAG 检索增强方式，**不会在每次提问时把全部笔记内容都发送给大模型**：

- **知识库模式**：先在本地索引中检索相关笔记和附件，再发送匹配到的片段。
- **当前笔记模式**：只使用当前打开的笔记。
- **选中文本模式**：只使用当前选择或粘贴的文本。
- **本地模型**：使用 Ollama 等本地服务时，可让问答内容留在自己的设备或服务器中。

> 使用在线 Embedding 或在线大模型时，建立索引或回答问题所需的相关文本会发送给你自行配置的服务商。身份证、密码、API Key、助记词等高度敏感信息仍不建议以明文保存。

### 2. 让 Claude Code / Cursor / VS Code 连接 Nowen Note（MCP Server）

Nowen Note 的 MCP Server 可连接 Claude Code、Cursor、VS Code 等客户端。在 **Personal API Token 授权范围**内使用笔记、知识树、个人任务 / 项目、文件管理及个人自动化能力；已授权的团队笔记本仍受团队角色与目录权限限制。部分写入工具要求先预览、明确确认，并通过并发版本校验。高风险功能默认不开放，不能绕过笔记本范围与用户权限。

- [MCP Server 中文安装与团队空间授权教程](./docs/tutorials/mcp.md)
- [MCP Server English guide](./docs/tutorials/mcp.en.md)
- [nowen-mcp 包说明](./packages/nowen-mcp/README.md)

目前可通过源码构建 `packages/nowen-mcp` 并使用 `bin/nowen-mcp.mjs` 作为客户端入口（Node.js 24.22.1+（24.x LTS））；`dist/scoped-entry.js` 仅供启动器内部加载。标准接入以 stdio 为主；v1.5.2 另提供**需要明确开启、仅限本机回环地址且要求认证**的 Streamable HTTP 接入。请为不同客户端创建独立、最小权限的 Token，勿在配置中写入管理员密码。

## 近期版本亮点

### v1.6.7（2026-12-28 正式发布）

- **性能与流畅度。** 优化首屏按需加载、大片库目录和搜索、首次同步与长文编辑。中文 Web 首屏脚本下载量在发布前实测减少约 30%（具体体验取决于设备、数据和网络）。
- **多端同步与数据保护。** 真实展示本机保存与远端同步状态，断网修改和附件自动重试；增强工作区撤权、冲突保留和导出恢复，修复部分旧版本覆盖与丢字问题。
- **编辑器与日常工作台。** 新增收藏独立页面、周期日程计划；侧栏拖拽和右键管理，富文本标题折叠、思维导图节点图片与轻量富文本、表格交互改善。
- **移动与桌面。** Android 改善离线编辑、附件队列和列表搜索；桌面可独立本机使用，并按本机账号隔离同步。五种语言的界面与桌面菜单进一步补齐。
- **AI、MCP 与安全。** Gemini OAuth 接入、ChatGPT/Gemini 按授权范围扩展只读；修复同步管理权限、分享身份、令牌授权、密码目录等问题。推荐旧版本尽快升级。

[v1.6.7 发布说明与安装包](https://github.com/cropflre/nowen-note/releases/tag/v1.6.7) · [官网下载中心](https://nowen.cn/#/note/download) · [Docker Hub v1.6.7](https://hub.docker.com/r/cropflre/nowen-note/tags?name=v1.6.7)

本次 GitHub Release 提供 Windows 安装版/便携版、macOS Apple Silicon/Intel 双架构、Linux x64 AppImage/DEB、Android APK/AAB、飞牛 Docker FPK。Docker Hub 提供 AMD64 / ARM64 双架构镜像。鸿蒙、Microsoft Store 和浏览器剪藏扩展独立分发，以上架版本为准；本次未包含 iOS、绿联 UPK 和独立剪藏扩展安装包。

> [!IMPORTANT]
> **升级前请完整备份数据库、附件和部署配置，并确认可恢复。** 迁移后的数据库不能直接用 1.6.6 或更早版本打开；回退须还原升级前备份。Android 应安装完整 APK，不要只依赖应用内热更新。本次 macOS 安装包未进行 Apple Developer ID 签名或公证，Windows 直接下载 EXE 未提供代码签名。飞牛端口 3501 仅监听 IPv4。

### 近期历史版本

- **v1.6.6**（2026-12-19）：改善自动保存、富文本排版、小屏待办和 MCP OAuth 接入。[发布说明](https://github.com/cropflre/nowen-note/releases/tag/v1.6.6)

- **v1.6.5**（2026-12-14）新增 Markdown 行内预览、脑图流程图、桌面速记和待办小窗。[发布说明](https://github.com/cropflre/nowen-note/releases/tag/v1.6.5)

- **v1.6.2**（2026-11-26）新增 Word、PPT 和 Excel 编辑能力，改善 NAS 同步、附件和团队协作。[发布说明](https://github.com/cropflre/nowen-note/releases/tag/v1.6.2)

- **v1.6.1**（2026-11-23）为 Windows、macOS、Linux 和 Android 引入应用内热更新，改善编辑器、分享页和登录流程。[发布说明](https://github.com/cropflre/nowen-note/releases/tag/v1.6.1)

- **v1.6.0**（2026-11-21）更新扩展中心和设置，改进笔记导入、AI 对话归档与说说附件，并扩展 MCP 团队空间授权和个人任务操作。[发布说明](https://github.com/cropflre/nowen-note/releases/tag/v1.6.0)
- **v1.5.5**（2026-11-09）增强 Web、桌面和 Android 双向同步、知识树冲突处理和桌面启动恢复。[更新说明](./docs/releases/v1.5.5.md)
- **v1.5.4**（2026-11-02）新增 AI 修改审核和 Markdown 章节折叠，增强附件恢复与桌面 NAS 离线体验。[更新说明](./docs/releases/v1.5.4.md)
- **v1.5.3**（2026-10-23）改进笔记编辑、图片管理、加密操作、日历提醒和多平台稳定性。[发布说明](https://github.com/cropflre/nowen-note/releases/tag/v1.5.3)
- 更早版本：v1.5.1 见 [v1.5.1 发布说明](https://github.com/cropflre/nowen-note/releases/tag/v1.5.1)；完整历史见 [更新日志](https://github.com/cropflre/nowen-note/blob/v1.6.7/CHANGELOG.md)。

## 数据、备份与配置

### 持久化目录

容器内的持久化根目录是 **`/app/data`**，不是 `/data`。默认 Compose 使用名为 `nowen-note-data` 的 Docker Volume。

```text
/app/data/
├── nowen-note.db
├── attachments/
├── backups/
├── fonts/
└── .jwt_secret
```

- 正式生产数据库统一为 **SQLite（WAL 模式）**，主文件是 `/app/data/nowen-note.db`（兼顾个人桌面端、NAS 与小团队自托管的零运维与单文件备份体验）。
- **切勿将 `/app/data`（SQLite 运行目录）直接挂载到 NFS / SMB 网络盘或 OneDrive / iCloud 等网盘同步目录**，网络文件系统可能导致 WAL 文件锁失效并损坏数据库；请将数据目录保留在宿主机本地磁盘/Docker 本地卷，再通过内置自动备份、WebDAV 或邮件同步到异地。
- 附件默认存储在 `/app/data/attachments`，新文件按 `YYYY/MM` 分目录。
- 自动备份默认位于 `/app/data/backups`。
- 生产环境建议把 `BACKUP_DIR` 映射到独立物理磁盘，并遵循 3-2-1 备份原则。
- 仓库内遗留的 PostgreSQL 适配脚手架已暂停推进，正式部署、升级与恢复均以 SQLite 为唯一官方支持基线。

### 常用环境变量

完整模板见 [`.env.example`](./.env.example)。

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `NOWEN_PORT` | `3001` | Compose 对外暴露端口 |
| `NOWEN_DOMAIN` | 空 | 可选 Caddy HTTPS 模板的公网域名，仅填写主机名 |
| `TZ` | `Asia/Shanghai` | 容器时区，会影响任务日期与日记自然日期判断 |
| `PUBLIC_WEB_ORIGIN` | 空 | 反向代理或公网域名，用于生成正确的分享链接 |
| `FILE_PUBLIC_ORIGIN` | 继承 `PUBLIC_WEB_ORIGIN` | 文件管理 / 图床复制直链使用的独立公网域名；上传、预览和本人下载仍走当前连接地址 |
| `JWT_SECRET` | 自动生成并持久化 | 登录、会话与部分加密回退；多实例部署时必须统一配置 |
| `BACKUP_DIR` | `/app/data/backups` | 自动备份目录 |
| `BACKUP_WEBDAV_ENCRYPTION_KEY` | 回退到 `JWT_SECRET` | 加密保存 WebDAV 凭据，生产环境建议单独配置 |
| `CORS_ORIGINS` | 内置原生客户端来源 | 额外允许的网页 Origin，逗号分隔 |
| `MAX_ATTACHMENT_SIZE_MB` | `100` | 单个附件大小上限 |
| `ATTACHMENT_STORAGE` | `local` | 设为 `s3` 后可接入 S3 / R2 / MinIO |
| `NOWEN_PLUGIN_OPEN_MODE` | `1` | [插件开放模式](./docs/plugin-platform/README.md#开放模式165-起默认开启)：管理员安装的插件直接授权并启用；设为 `0` 恢复逐项审批和原有限制 |
| `NOWEN_UPDATER_TOKEN` | 空 | 启用 Docker 在线升级代理 |

- [附件对象存储](./docs/object-storage.md)
- [WebDAV 远程备份](./docs/webdav-backup.md)
- [邮件备份配置](./docs/backup-email-smtp.md)

## 客户端与平台状态

| 平台 | 获取 / 构建方式 | 状态说明 |
| --- | --- | --- |
| **Web / Docker** | Docker Hub 或源码构建 | 推荐部署方式；镜像可构建 `amd64`、`arm64` 或多架构版本 |
| **Windows / macOS / Linux** | [GitHub Releases](https://github.com/cropflre/nowen-note/releases) 或 `npm run electron:build` | Electron 客户端可连接远程服务，也可使用本地后端 |
| **Android** | Releases APK 或在 `frontend/` 下使用 Capacitor 构建 | 正式维护；支持系统分享导入、Markdown 导入、沉浸式编辑、移动端知识树、图片手势预览、系统原生任务提醒，以及远程连接 NAS 服务登录 |
| **iOS** | Capacitor 工程与 GitHub Actions / TestFlight 流程 | 需要 Apple 签名与开发者账号，详见 [iOS 发布指南](./docs/iOS-Release.md) |
| **HarmonyOS** | 使用 DevEco Studio 打开 [`nowen-harmony/`](./nowen-harmony/) | ArkTS + ArkWeb MVP；部分原生能力仍在完善 |
| **fnOS** | Releases 中的 `.fpk` | 从 v1.6.2 起提供 AMD64 / ARM64 通用飞牛安装包，部署后可通过局域网或公网地址远程连接登录 |
| **绿联 UGOS** | Releases / 构建脚本中的 `.upk` | 支持绿联 NAS 安装，依赖具体设备架构与应用安装能力；部署后可通过局域网或公网地址远程连接登录 |
| **其他 NAS** | Docker Compose | 群晖、威联通、极空间等可按 Docker 方式部署 |

> 各平台实际发布的安装包以 [GitHub Releases](https://github.com/cropflre/nowen-note/releases) 为准。

桌面端最低要求 macOS 12（Monterey）；macOS 11 用户不会收到该版本的自动更新。完整升级说明见 [Node 24 迁移说明](./docs/node24-upgrade.md)。

## 本地开发

要求 Node.js 24.22.1+（24.x LTS）、npm、Git。Electron 和原生依赖构建还需要对应平台的编译工具链。

```bash
git clone --branch v1.6.7 https://github.com/cropflre/nowen-note.git
cd nowen-note
npm install
npm run install:all
npm run dev
```

也可以分别启动：

```bash
npm run dev:backend
npm run dev:frontend
```

访问 `http://localhost:5173`。

常用命令：

```bash
npm run build:all                 # 构建前端与后端
npm run electron:dev              # Electron 开发
npm run electron:build            # Electron 打包
(cd backend && npm test)          # 后端测试
(cd frontend && npm run test:run) # 前端测试
```

Android：

```bash
cd frontend
npm run cap:build
npx cap open android
```

> Web、Electron 和移动端构建统一使用 Node.js 24.22.1（24.x LTS）；运行 `nvm install && nvm use` 可切换到项目版本。

iOS：

```bash
npm run cap:sync:ios
npm run cap:open:ios
```

## 技术架构

| 层 | 主要技术 |
| --- | --- |
| **前端** | React 19、TypeScript、Vite 5、Tailwind CSS、Tiptap 3、CodeMirror 6、Yjs、IndexedDB |
| **后端** | Node.js 24 LTS、Hono 4、WebSocket、better-sqlite3、FTS5、sqlite-vec、sharp |
| **桌面端** | Electron 43、electron-builder、electron-updater |
| **移动端** | Capacitor 8（Android / iOS）、ArkTS + ArkWeb（HarmonyOS） |
| **存储与备份** | SQLite（WAL，唯一正式支持）、本地附件、S3 / Cloudflare R2 / MinIO、邮件与 WebDAV |
| **开放能力** | OpenAPI 3.0、TypeScript SDK、CLI、MCP Server、Webhook |

## 项目结构

```text
nowen-note/
├── frontend/       # React Web 与 Capacitor 客户端
├── backend/        # Hono API、数据库、同步与后台任务
├── electron/       # Electron 主进程与打包配置
├── packages/       # SDK、CLI、MCP 等开发者包
├── nowen-harmony/  # HarmonyOS ArkTS / ArkWeb 客户端
├── docs/           # 部署、教程与设计文档
└── scripts/        # 构建、迁移、打包与发布脚本
```

## AI Skills：让 AI 理解和操作 Nowen Note

仓库提供不同用途的 [Agent Skills](./.agents/skills/)。**Skill 是 AI 助手的工作指引，不是自动连接服务器的插件，也不包含任何私人笔记或 API 密钥。**

- **[nowen-note](./.agents/skills/nowen-note/SKILL.md)**：面向知识库使用者。指导 AI 在授权范围内搜索、读取、创建和整理笔记，通过 MCP（优先）或已配置的 CLI 操作。

仓库同时提供 [`.claude/skills/`](./.claude/skills/) 镜像，便于支持该目录的客户端使用。将对应 Skill 放到 AI 客户端支持的 Skills 目录，或让编码助手先阅读对应 `SKILL.md`；**不同客户端的自动发现规则以其文档为准**。

如需 AI **实际读取或写入你的笔记**，还需按 [MCP 安装教程](./docs/tutorials/mcp.md) 连接 Nowen Note，并创建限制笔记本和操作范围的 Personal API Token；仅安装 Skill 不会赋予数据权限。


## 文档导航

- [Nowen 官方网站](https://nowen.cn/)
- [Nowen Note 多平台下载中心](https://nowen.cn/#/note/download)
- [Nowen 官方帮助中心](https://nowen.cn/#/note/tutorials)
- [仓库内教程索引](./docs/tutorials/README.md)
- [MCP Server 安装与使用](./docs/tutorials/mcp.md)
- [编辑器 Agent P0 使用与限制（开发分支）](./docs/user/editor-agent.md)
- [完整部署指南](./docs/deployment.md)
- [Docker 在线升级与恢复](./docs/docker-online-update.md)
- [WebDAV 远程备份](./docs/webdav-backup.md)
- [附件对象存储](./docs/object-storage.md)
- [邮件备份配置](./docs/backup-email-smtp.md)
- [ARM64 部署](./docs/deploy-arm64.md)
- [iOS 发布指南](./docs/iOS-Release.md)
- [Release Center 构建与发布职责](./docs/architecture/release-center.md)
- [历史 GitHub 桌面产物汇总流程（非当前正式发版入口）](./docs/releases/github-release-assets.md)
- [隐私策略](./docs/PRIVACY.md)
- [浏览器剪藏扩展](https://chromewebstore.google.com/detail/nowen-note-web-clipper/nglkodhfdbnfielchjpkjhenfaecafpg)
- OpenAPI：服务启动后访问 `/api/openapi.json`

## 当前边界

- **数据库**：面向个人与小团队自托管场景，SQLite（WAL 模式）为唯一正式支持的生产数据库；仓库中历史预研的 PostgreSQL 适配器与脚本已暂停推进，不建议用于生产部署。
- **格式互转**：Markdown 与富文本互转会尽量保留主要结构，但高度定制的 HTML、复杂扩展节点或第三方语法仍可能需要人工检查。
- **AI 隐私**：使用在线 Embedding 或在线大模型时，相关文本会发送到用户自行配置的服务商；敏感信息建议使用本地模型或不要存储。
- **WebDAV**：用于上传已经完成的备份文件，不是实时同步、数据库运行目录或附件在线存储后端。
- **Docker 在线升级**：只支持官方 Compose 受管部署，不支持任意容器、任意镜像或 NAS 应用包。
- **macOS**：安装包若未经过 Apple 公证，首次打开可能需要执行 `xattr` 解除隔离，详见 [桌面端教程](./docs/tutorials/desktop.md)。
- **移动端**：Android 维护最完整；iOS 与 HarmonyOS 的分发、签名和部分原生桥接能力仍受平台工具链限制。
- **快速迭代**：功能和安装包更新较快，请以 Releases、应用内版本信息和 [CHANGELOG.md](https://github.com/cropflre/nowen-note/blob/v1.6.7/CHANGELOG.md) 为准。

## 版本与更新

README 维护稳定的产品定位、能力范围、近期版本和部署方式；完整提交历史请查看更新日志。

- [查看最新 Release](https://github.com/cropflre/nowen-note/releases/latest)
- [查看完整更新日志](https://github.com/cropflre/nowen-note/blob/v1.6.7/CHANGELOG.md)
- [查看 Issues 与开发进度](https://github.com/cropflre/nowen-note/issues)

## 参与贡献

欢迎提交 Issue、功能建议和 Pull Request。提交代码前建议至少完成：

```bash
npm run build:all
(cd backend && npm test)
(cd frontend && npm run test:run)
```

反馈入口：

- [GitHub Issues](https://github.com/cropflre/nowen-note/issues)
- QQ 群：`1093473044`

## 友情链接

- [LINUX DO](https://linux.do/) — 新的理想型社区，真诚、友善、团结、专业

## 支持作者

如果 Nowen Note 对你有帮助，欢迎扫码请作者喝杯咖啡。感谢每一份支持，它会帮助项目持续维护和迭代。

<table align="center">
  <tr>
    <th>微信赞赏</th>
    <th>支付宝赞赏</th>
  </tr>
  <tr>
    <td align="center"><img src="./frontend/src/assets/sponsor/weixin.jpg" alt="微信赞赏码" width="260" /></td>
    <td align="center"><img src="./frontend/src/assets/sponsor/zhifubao.png" alt="支付宝赞赏码" width="260" /></td>
  </tr>
</table>

也可以阅读 [作者感言](./AUTHOR_STORY.md)。

## License

正式发布的 **v1.6.7** 自有代码采用 [GNU AGPLv3 only](https://github.com/cropflre/nowen-note/blob/v1.6.7/LICENSE) 或[独立商业许可](https://github.com/cropflre/nowen-note/blob/v1.6.7/COMMERCIAL.md)。个人和企业自托管、收费服务均可在遵守适用开源条款的前提下使用；第三方组件遵循各自许可。此前按 GPLv3 获得的软件副本仍按原许可证使用。本页所在 main 源码快照的许可仍以其 [LICENSE](./LICENSE) 文件为准。

[完整许可范围与源码获取](https://github.com/cropflre/nowen-note/blob/v1.6.7/LICENSING.md) · [商业授权咨询](mailto:nowenlab@qq.com)

<!-- CHANGELOG:BEGIN -->
<!-- 详细版本记录请查看 CHANGELOG.md；README 仅维护稳定能力与近期重点增强。 -->
<!-- CHANGELOG:END -->
