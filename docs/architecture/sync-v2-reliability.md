# v1.7.0 多端同步审计与恢复边界

基线 b8520ba2f，工作区与远端一致，git diff 为空。Node 24.22.1、npm 11.19.1，依赖按各端 package-lock，SQLite 原生模块在测试副本中按 ABI 137 重建。基线五套 137 项通过，DCC 13 项、1366 条映射。

| 能力 | 基线状态与实现 | 测试入口及风险 |
|---|---|---|
| 桌面 | 已有 backend/src/sync/{engine,outbox,applyLocal,remote}.ts，由 runtime 启动，按 Profile 排队，先写库再 ACK | backend/tests/sync-v2-engine.test.ts。部分实现，普通异常中断 Scope 循环，Push 结果集合缺少完整性验证 |
| 服务端 | 已有 backend/src/routes/sync-v2.ts，scopes/plan/changes/snapshot/push/ack 及订阅绑定 | sync-v2-first-download-cost.test.ts 核对 ID，缺同版本内容校验 |
| 工作区 | 已有 sync/{workspaceScopes,workspaceOwnerTransfer,transferTags}.ts 与 v175/176，按当前个人快照全量证明 owner 迁移，旧意图冻结 | sync-v2-workspace-multidevice.test.ts，已有 workspace-copy 的 2076/29 复制回归，仍需验证独立写入排空 |
| Web | 已有 frontend/src/lib/{syncEngine,offlineQueue,conflictResolution}.ts，远端优先，REST 队列用 localStorage 按服务器和账号隔离，Yjs 更新用 IndexedDB | frontend/e2e/three-end-sync.spec.ts，隐私窗口或清浏览器数据会破坏离线保证 |
| Native | 已有 frontend/src/lib/{mobileSyncEngine,nativeLocalRepository,nativeAttachmentStore,mobileNoteSyncReceipt}.ts，独立 SQLite 与文件状态 | sync-v2-mobile-multidevice.test.ts，三个隔离库，系统后台行为未验证 |
| 协作与冲突 | 部分实现，backend/src/services/yjs.ts 和 sync/{localNoteBridge,conflict,resolve}.ts，先刷新房间再应用，历史保留，缺可信三方合并 | yjs-durability.test.ts、sync-v2-two-engines-contract.test.ts |
| 文件 | 部分实现，sync/blob.ts、routes/sync-v2-blob.ts 与 services/attachment-storage，HEAD、限并发、SHA-256，Buffer 峰值风险 | sync-v2-attachment-recovery.test.ts，S3 与真机未验证 |
| 恢复与升级 | 已有 backend/src/db/schema.ts 与迁移，Electron 打开前检查版本，Native 独立保护 | electron/__tests__/hotUpdateDatabaseGuard.test.js，回退前须还原匹配版本的完整备份 |
| 诊断 | 部分实现，routes/sync-local.ts 和 sync/diagnostics.ts，撤权导出与复制、目录修复预览 | sync-v2-attachment-diagnostics.test.ts，单篇收据不能从全局时间推导 |

## 实验室

backend/tests/sync-lab.ts 在临时目录创建服务端与桌面 SQLite，127.0.0.1 随机端口，固定种子 170，四层目录、标签、Markdown、长文及 JSON。团队、附件与三端的隔离实验复用上表独立套件。基准进程不接生产。故障注入见 sync-v2-wan-reliability、sync-v2-snapshot-resilience、sync-v2-mobile-multidevice、sync-v2-attachment-recovery。设备证据另计。

## 候选实现与协议边界

### 个人数据核查

服务端仅在个人 Scope 声明 `integrity: personal-v1`。本机从现有桌面设置发起 POST `/api/sync/local/integrity/preview`，提供当前 Profile。核查需要当前账号、当前服务器实例、已启用的 Profile、有效访问指纹、无错误的相同游标，个人空间没有未决写入或冲突。未声明能力的旧服务端仍可普通同步，不能宣称核查通过。未增加后台定时扫描。

服务端 GET `/api/sync/v2/integrity` 每次重新鉴权并验证个人范围、水位与参数。按稳定 ID 顺序对笔记正文和元数据、目录、标签、关联与附件清单分别计算 SHA-256。每页上限 128，先比较摘要，仅在差异页取明细。本机独有数据按同一远端区间继续翻页。每轮限制 2048 次预算和 120 秒，桌面接口支持请求中断和总超时。数据库正文、绝对路径和凭证不进入摘要响应。软删除字段参与核查，物理删除墓碑、全部业务实体、团队空间与筛选订阅尚未覆盖，不能将结果当作全库证明。

POST `/api/sync/local/integrity/apply` 重新计算预览、验证确认标记和指纹，建立完整备份，再经 Snapshot 读取远端内容。最多修复 20 篇同版本、同元数据、未锁定、未删除、无受保护内容的普通 Markdown。刷新本地协作房间后再次校验账号、队列及两侧证明，在 SQLite 事务内应用和复核，之后通知本机编辑器。不会推断删除，不移动同步游标。差异本身不能证明哪一侧正确，必须由用户确认。备份创建失败即停止，未在每次操作后完整演练备份还原。若操作后出现问题，暂停同步并保留当前库，先在隔离目录校验和试还原对应备份。

### 队列、权限与冲突

- 每轮先核查授权。保留既有撤权冻结、所有者迁移证明、工作区导出与复制。普通下行失败保留相应水位，继续独立 Scope。网络退避在已有阶梯上引入 0.85 至 1 的随机因子。身份失效和共享的前置步骤仍可影响整轮。
- Push 回执必须与该批 mutationId 一一对应，验证已提供的范围、指纹、状态、版本和水位。明确 applied / duplicate 后事务出队。丢回执后先重放原合并组，后续保存独立排队。冲突先转存，未解决冲突阻断同实体后续写入，并在远端实体缺失或已删除时向下阻断已建模的子级 upsert 依赖；永久失败阻断已建模的子级 upsert 依赖，子实体删除（如跨空间错绑标签清理）不被父级编辑冲突误拦。依赖图见 backend/src/sync/dependencies.ts，未覆盖所有业务对象。仅重试失败写入保持常规拉取，跳过附件传输。
- 已确认的同一空闲 ACK 最长复用 30 秒。个人知识树快照缓存按连接、账号、SQLite total_changes 和 data_version 失效，最长 15 秒。团队可见性逐次重新计算。
- `NOWEN_SYNC_MARKDOWN_MERGE=1` 在桌面引擎启用受限合并，默认关。只保留最近 64 个已拉取的合格基线。版本、归属、元数据与实时本机正文都必须匹配。普通段落边界不变且修改互不重叠时才尝试组合，拒绝歧义和结构化语法；历史保留，按服务端当前版本再次提交。重启、基线淘汰、加密、富文本或高风险格式走原冲突流程。若冲突后又编辑，原记录保留，旧选择失效，按更新内容重新复核。
- Web 和 Native 保留独立队列与既有单篇收据机制。Yjs 的 IndexedDB 只证明浏览器持久化；通过服务端实际内容确认交付。未引入第二套 CRDT 或转换历史 Office、表格和思维导图。

### 附件

桌面普通附件具备有效 SHA-256 且至少 8 MiB 时尝试 `/api/sync/v2/blob/:attachmentId/parts`。POST 查询前缀，PUT 顺序追加，GET 206 读取分段。每片 2 MiB，末片可短。校验本片、偏移和最终全文件哈希，写入新对象后再切换数据库引用。上传身份绑定账号、空间、所属笔记、附件、大小和摘要，下载按服务器、Profile、Scope、附件和内容隔离。每次调用重验授权。丢失回执后重新 POST，未完成尾片回到片段边界。请求结束前后仍需防范存储或权限改变，上传完成但引用事务失败可能留下孤立对象，禁止自动删除原件。

临时目录 `.sync-parts-v1` 位于附件目录的父目录。单进程最多 6 个活跃前缀，暂存上限按 128 份、16 GiB 保守预留，新建会话时清理超过 24 小时的非活跃前缀。可通过 `NOWEN_SYNC_PART_KIB_PER_SECOND` 为每个桌面客户端设置分段传输总速率，最小 1 KiB/s，未设置时不限速，允许初始一片突发。上传仍受产品大小上限约束。旧服务端的 404 / 405 回落整文件，不能据此删除。小文件支持经结构化回执确认和哈希核对，旧服务端缺少足够证据时可能需要重新验证。Cloudflare 运行时不提供新分段路由。对象存储、移动端、共享多进程存储和到期会话回收仍需专项实测。

## 迁移与回退

无新增迁移，沿用 schema 181。合成数据从 v1.6.6 的 164 和 v1.6.7 的 174 升级。旧程序不可直接打开新库。回退须停止写入、另存当前数据库和附件，先验证对应旧版完整备份，再在独立目录恢复匹配版本。不能通过清空 Outbox、冲突或删除工作区来消除错误。

详见[验收账本](../releases/v1.7.0-sync-reliability-checklist.md)和[基准数据](../performance/v1.7.0-sync-benchmark.md)。
