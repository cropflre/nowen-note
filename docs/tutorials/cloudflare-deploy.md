# Cloudflare Workers 免费一键部署教程（无需服务器）

> 面向不想买服务器、不想折腾 Docker 和 HTTPS 证书的个人用户：使用 **Cloudflare Workers Free + 免费 SQLite Durable Objects**，3 分钟部署一套只属于自己的在线 Nowen Note（弄文笔记）。无需绑卡、无需独立域名、无需配置 R2。

---

## 方式一：网页点按钮一键部署（最简单，无需命令行）

**准备条件**：一个免费的 GitHub 账号 + 一个免费的 Cloudflare 账号。

1. **点击下方一键部署按钮**：

   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cropflre/nowen-note/tree/main/deploy/cloudflare)

2. **登录并授权**：
   - 登录你的 Cloudflare 账号（使用免费的 Workers Free 套餐即可）。
   - 按页面提示授权 GitHub，Cloudflare 会自动把仓库 Fork 一份到你的账号下用于自动构建。
3. **填写管理员初始密码**：
   - 在 `ADMIN_PASSWORD` 一栏输入你想要设置的管理员密码（**至少 8 位**）。
4. **点击 Deploy（部署）**：
   - 等待约 1～3 分钟构建完成，页面会给出你的专属访问地址：`https://nowen-note.<你的子域>.workers.dev`。
5. **登录使用**：
   - 用户名：`admin`
   - 密码：刚才填写的 `ADMIN_PASSWORD`（登录后可在「设置」中修改密码）。

---

## 方式二：发给 AI Agent 一键傻瓜式安装（推荐开发者/AI 用户）

如果你平时使用 **Antigravity、Claude Code、Cursor、Codex、Windsurf** 等带终端能力的 AI 编程助手，直接把下面整段提示词发给它即可自动完成克隆、登录授权、部署与健康检查：

```text
请帮我把开源项目 Nowen Note（弄文笔记）免费一键部署到我的 Cloudflare Workers 账号。请严格按以下步骤执行，全程用简体中文向我汇报：

1. 检查环境：
   - 确认本机已安装 git、node（建议 20+）和 npm；如果缺少，给出明确安装指引并暂停。

2. 获取代码：
   - 如果当前目录不是 nowen-note 仓库，请浅克隆仓库的 main 分支：
     git clone --depth 1 --branch main https://github.com/cropflre/nowen-note.git
   - 进入 deploy/cloudflare 目录，执行 npm ci。

3. 登录 Cloudflare：
   - 运行 npx wrangler whoami 检查是否已登录。
   - 如果未登录，执行 npx wrangler login 并提示我在浏览器里点击确认授权，等我确认后再继续。

4. 询问并安全传入管理员密码：
   - 问我想要设置的管理员初始密码 ADMIN_PASSWORD（至少 8 位），或者帮我随机生成一个强密码并告诉我。
   - 不要把密码写入 Git 仓库任何文件；请把 ADMIN_PASSWORD=<密码> 写入系统临时文件（如 /tmp/nowen-cf-secrets.env，权限设为 600）。

5. 部署到 Cloudflare Workers Free：
   - 在 deploy/cloudflare 目录运行：
     npm run deploy -- --secrets-file /tmp/nowen-cf-secrets.env
   - 部署完成后立即删除临时密码文件 /tmp/nowen-cf-secrets.env。
   - 如果构建或部署报错，请直接告诉我错误原因和修复步骤，不要修改业务源码。

6. 验证与交付：
   - 部署成功后，请求输出网址的 /api/health 确认服务可用。
   - 最后清晰列出：我的专属访问网址（*.workers.dev）、管理员用户名（admin）、初始密码，以及登录后修改密码的提示。
```

---

## 方式三：本机命令行手动部署

```bash
git clone --depth 1 --branch main https://github.com/cropflre/nowen-note.git
cd nowen-note/deploy/cloudflare
npm ci
npx wrangler login
```

在仓库外创建一个临时密码文件（例如 `/tmp/nowen-cf-secrets.env`）：

```bash
printf 'ADMIN_PASSWORD=请替换为你的8位以上强密码\n' > /tmp/nowen-cf-secrets.env
chmod 600 /tmp/nowen-cf-secrets.env
npm run deploy -- --secrets-file /tmp/nowen-cf-secrets.env
rm -f /tmp/nowen-cf-secrets.env
```

---

## 免费额度与功能边界（重要）

Cloudflare Workers 免费部署适合**个人轻量笔记与在线试用**，架构上与 Docker/NAS 完整版相互独立：

| 项目 | Cloudflare Workers 免费版 | Docker / NAS 完整版 |
|---|---|---|
| **服务器成本** | 0 元（Workers Free + 免费 SQLite DO） | 需要自己的电脑 / NAS / VPS |
| **已支持核心功能** | 登录、笔记本、笔记、标签、知识树、全文搜索、附件上传下载 | 全量功能 |
| **附件容量** | 独立 `ATTACHMENTS` SQLite DO，内置 **900 MB** 写入上限保护；单次上传上限 **8 MiB** | 取决于本机磁盘或外部 S3 / R2 |
| **暂不支持 / 待适配** | 实时协作、插件、后台任务提醒、完整跨设备同步、备份恢复、外部 AI | 全部支持 |

### 免费用量说明
- Workers Free 的 SQLite Durable Object 上限为单个对象 1 GB、账号总计 5 GB。本部署将笔记库（`NOWEN`）与附件库（`ATTACHMENTS`）拆分为两个独立对象，并将附件库写入上限保护在 **900 MB**。
- 达到存储上限或每日免费请求额度后，新增写入会暂停，**已有数据不会丢失**；每日额度在 UTC 00:00 自动重置。
- 更多技术细节与升级说明见 [deploy/cloudflare/README.md](../../deploy/cloudflare/README.md)。
