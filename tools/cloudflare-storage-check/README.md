# Nowen Note 的 Cloudflare 数据库兼容性检查

这是全托管迁移的本地验证工具。测试从临时空库运行 Nowen Note 的实际 SQLite 初始化和全部迁移，然后将 schema 装入本地 workerd 的 SQLite Durable Object。测试使用合成数据，默认 Worker 入口返回 404。

```bash
npm ci --prefix backend
npm ci --prefix tools/cloudflare-storage-check
npm test --prefix tools/cloudflare-storage-check
```

如果现有 `better-sqlite3` 是按 Electron ABI 编译的，可以设置 `NOWEN_STORAGE_CHECK_NODE` 为实际 Electron 可执行文件，并设置 `ELECTRON_RUN_AS_NODE=1`，让导出 schema 的子进程使用该运行时。

初次验证以 v1.6.3 的 SQLite schema v154 为基线。663 个对象可以创建。当前笔记写入依赖检索触发器调用的 `nowen_search_normalize`，在 Durable Object 中失败。测试核对笔记和变更记录没有写入、同事务的目录修改回滚。

测试随后仅在临时库移除三条依赖该函数的检索触发器，用项目现有的 JavaScript 规范化函数生成搜索投影。合成笔记、FTS5 索引和真实 Sync V2 Change Feed 触发器产生的记录在一个事务中提交。重启 workerd 后仍可按半角关键词查到标题含全角字母的笔记，另一个 Durable Object 也看不到该对象的表。

要部署完整应用，需先将文本规范化投影移出 SQLite 自定义函数调用，让笔记、检索索引与同步变更继续在一个事务中提交。还需迁移 Node 文件和原生模块调用、实时协作、后台任务及备份恢复。对象存储可复用 R2；向量索引需将 `sqlite-vec` 派生数据重建到 Cloudflare 支持的存储。现有实例的数据迁移应另外做备份和恢复演练。

相关一致性验收对应 DCC-001（提交才确认）、DCC-003（故障回滚和重试）、DCC-005（同步变更和游标）及 DCC-006（身份作用域）。本地测试只覆盖上述数据库行为，还需通过真实 API、跨设备同步及 Cloudflare 部署验收。
