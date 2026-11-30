# 弄文笔记 · Cloudflare 一键部署（免费版候选，实验性）

> 当前可试用登录、笔记本、笔记、标签、知识树、搜索及 R2 附件。编辑器通过 HTTP 保存。实时协作、插件、后台任务提醒、完整跨设备同步、备份恢复与 AI 仍待适配。

## 部署

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cropflre/nowen-note/tree/codex/cloudflare-nowen-note/deploy/cloudflare)

1. 点击上面的按钮，登录（或注册）Cloudflare 账号。
2. 填写 `ADMIN_PASSWORD`，这是管理员账号 `admin` 的初始密码，至少 8 个字符。
3. 点击部署，等待构建完成，打开分配的 `*.workers.dev` 地址，用 `admin` 和刚才的密码登录。

笔记和附件元数据保存在 Durable Object SQLite，文件内容保存在通过 `ATTACHMENTS` 绑定的私有 R2 桶。Cloudflare 可在部署时自动创建 R2 桶。账号须先启用 R2，保留桶的私有访问设置。登录签名密钥在首次启动时生成并保存在 Durable Object。

连接已有私有桶时，在 `wrangler.jsonc` 的 `ATTACHMENTS` 绑定中填写 `bucket_name`。更新部署时沿用原桶，已有附件才能继续读取。

## 命令行部署

```bash
cd deploy/cloudflare
npm ci
npm run deploy -- --secrets-file /path/to/protected/deploy-secrets.env
```

将 `ADMIN_PASSWORD` 写入未纳入 Git 的部署密钥文件。要在本地试跑，将测试密码写入 `deploy/cloudflare/.dev.vars` 后运行 `npm run dev`。本地开发使用模拟 R2。

## 限制

- 整个后端运行在名为 `main` 的单个 Durable Object 里，所以**只支持一个实例（个人或小团队使用）**。
- 免费版 Durable Object 的 SQLite 上限 1 GB，另有每日请求与读写行数额度。
- 免费版 Workers 每次 HTTP 请求 CPU 约 10 毫秒；密码哈希等计算可能超限，需在真实环境实测。
- 全文搜索在 Workers 中的字面匹配只折叠 ASCII 大小写；FTS 索引不受影响。
- 普通附件上传请求最多 8 MiB，包含 multipart 表单开销。附件读写复用现有的权限校验，缩略图和需要原生工具转码的预览可能降级。
- R2 免费额度包含 Standard 存储每月 10 GB-month、100 万次 A 类和 1000 万次 B 类操作，超额按量计费。详见 [Cloudflare R2 定价](https://developers.cloudflare.com/r2/pricing/)。
