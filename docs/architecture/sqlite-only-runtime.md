# 数据库策略：SQLite-only（1.7.0）

正式产品运行时只支持 SQLite（桌面、服务端、Docker/NAS）；Cloudflare 实验部署保留自己的 SQLite 兼容存储路径。现有用户不需要迁移数据库，所有 SQLite 迁移、安全约束、同步、备份和恢复逻辑继续维护。

- 清理 PostgreSQL 试点适配器、方言辅助函数、独立 SQL、依赖、测试、部署配置和 CI；不会改变 SQLite 数据文件或迁移版本。
- 通用 DatabaseAdapter、Repository 和 QueryService 边界继续保留。
- PostgreSQL 独立历史开发分支 `pg-migration-unified` 及 Git 历史保留，历史试点报告不是当前功能承诺。
- 后续如果决定支持大型企业数据库部署，必须独立设计迁移、授权及备份恢复并通过真实引擎端到端验收。
