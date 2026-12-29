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

## 分支预览

Workers Builds 使用 `wrangler preview` 时，预览中的笔记和附件分别绑定本预览的两个 Durable Object 命名空间。类和迁移仍在顶层声明。使用预览 API 前，在 Cloudflare 的 Previews Base 或对应预览中单独配置至少 8 位的 `ADMIN_PASSWORD` 密钥。不要复用生产密码，也不要把密码写进配置文件。未配置时后端会拒绝初始化，预览构建成功仅说明代码上传成功。参见 [Cloudflare 预览资源隔离说明](https://developers.cloudflare.com/workers/previews/resources/)。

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
