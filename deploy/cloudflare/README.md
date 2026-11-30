# 弄文笔记 · Cloudflare 一键部署（免费版候选，实验性）

> ⚠️ 当前只接通了：登录、笔记本、笔记、搜索。**附件、跨设备同步、协作、备份恢复、AI 等尚未适配**，请勿用于存放重要数据。

## 部署

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cropflre/nowen-note/tree/codex/cloudflare-nowen-note/deploy/cloudflare)

1. 点击上面的按钮，登录（或注册）Cloudflare 账号。
2. 填写 `ADMIN_PASSWORD`，这是管理员账号 `admin` 的初始密码。
3. 点击部署，等待构建完成，打开分配的 `*.workers.dev` 地址，用 `admin` 和刚才的密码登录。

不需要手动创建数据库、存储桶或密钥：数据库（Durable Object SQLite）由部署自动创建，登录签名密钥在首次启动时随机生成并保存在数据库所在的存储中。

## 命令行部署

```bash
cd deploy/cloudflare
npm install
ADMIN_PASSWORD=你的密码 npx wrangler secret put ADMIN_PASSWORD   # 或在 Cloudflare 控制台设置
npm run deploy
```

本地试跑：在 `deploy/cloudflare/.dev.vars` 写入 `ADMIN_PASSWORD=...`，然后 `npm run dev`。

## 限制

- 整个后端运行在名为 `main` 的单个 Durable Object 里，所以**只支持一个实例（个人或小团队使用）**。
- 免费版 Durable Object 的 SQLite 上限 1 GB，另有每日请求与读写行数额度。
- 免费版 Workers 每次 HTTP 请求 CPU 约 10 毫秒；密码哈希等计算可能超限，需在真实环境实测。
- 全文搜索在 Workers 中的字面匹配只折叠 ASCII 大小写；FTS 索引不受影响。
