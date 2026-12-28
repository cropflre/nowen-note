# 弄文笔记 · Cloudflare 一键部署（免费版候选，实验性）

> 当前可试用登录、笔记本、笔记、标签、知识树、搜索及 SQLite 附件。编辑器通过 HTTP 保存。实时协作、插件、后台任务提醒、完整跨设备同步、备份恢复与 AI 仍待适配。

## 部署

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cropflre/nowen-note/tree/main/deploy/cloudflare)

1. 点击上面的按钮，登录（或注册）使用 Workers Free 套餐的 Cloudflare 账号。
2. 填写 `ADMIN_PASSWORD`，这是管理员账号 `admin` 的初始密码，至少 8 个字符。
3. 点击部署，等待构建完成，打开分配的 `*.workers.dev` 地址，用 `admin` 和刚才的密码登录。

完整傻瓜式图文步骤与 **AI Agent 一键安装提示词**，请参阅 [Cloudflare Workers 免费一键部署教程](../../docs/tutorials/cloudflare-deploy.md)。

该部署使用 Workers Free 和两个 SQLite Durable Object。`NOWEN` 存放笔记、附件元数据和首次启动时生成的登录签名密钥。独立的 `ATTACHMENTS` 存放附件字节，每个文件分块写入，所有分块成功后才确认写入。

从旧版 R2 部署升级前，检查原桶对象和数据库中的附件引用。有附件时，先暂停附件上传，将原文件迁入 SQLite 附件库，并验证附件可下载，再切换存储绑定。迁移期间保留原桶及数据。

## 命令行部署

```bash
cd deploy/cloudflare
npm ci
npm run deploy -- --secrets-file /path/to/protected/deploy-secrets.env
```

将 `ADMIN_PASSWORD` 写入未纳入 Git 的部署密钥文件。要在本地试跑，将测试密码写入 `deploy/cloudflare/.dev.vars` 后运行 `npm run dev`。本地开发会模拟两个 SQLite Durable Object。

## 限制

- 应用和附件分别使用一个 Durable Object，适合个人或小团队。
- Workers Free 的 SQLite Durable Object 上限为单个对象 1 GB、账号总计 5 GB。部署将附件 SQLite 数据库的写入上限限制为 900 MB。
- 达到存储上限后，新增写入失败。达到每日请求或读写额度后，相应操作暂停，直到 UTC 时间每日 00:00 重置。已有数据会保留。详见 [Cloudflare 免费用量规则](https://developers.cloudflare.com/durable-objects/platform/pricing/)和 [SQLite 存储限制](https://developers.cloudflare.com/durable-objects/platform/limits/#what-happens-when-a-durable-object-exceeds-its-storage-limit)。
- 免费版 Workers 每次 HTTP 请求 CPU 约 10 毫秒；密码哈希等计算可能超限，需在真实环境实测。
- 全文搜索在 Workers 中的字面匹配只折叠 ASCII 大小写；FTS 索引不受影响。
- 普通附件上传请求最多 8 MiB，包含 multipart 表单开销。附件读写复用现有的权限校验，缩略图和需要原生工具转码的预览可能降级。
- 免费部署停用外部 AI 调用和日历对象存储导出。其他 Cloudflare 项目的费用由对应产品的用量决定。

## 官方演示站专属设置

仅在 `NOWEN_CLOUDFLARE_DEMO=1` 时启用每日北京时间 00:00 重置（UTC `0 16 * * *`）。旧 demo 登录失效，重新登录取得空白账号；事务检测跨账号级联变化并拒绝，不提供公开重置 HTTP 接口。附件对象字节保留，避免误删其他账号复用的存储。线上只更新 Worker 版本且保留原静态资源、数据库绑定和密钥。

本地合成测试：`cd tools/cloudflare-storage-check && npm ci && node demo-reset.test.mjs`（使用 Miniflare 模拟 DO，不连接线上数据）。
