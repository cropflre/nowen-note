# v1.7.0 多端同步审计与恢复边界

基线 b8520ba2f，工作区与远端一致，git diff 为空。Node 24.22.1、npm 11.19.1，依赖按各端 package-lock，SQLite 原生模块在测试副本中按 ABI 137 重建。基线五套 137 项通过，DCC 13 项、1366 条映射。

| 能力 | 基线状态与实现 | 测试入口及风险 |
|---|---|---|
| 桌面 | 已有 backend/src/sync/{engine,outbox,applyLocal,remote}.ts，由 runtime 启动，按 Profile 排队，先写库再 ACK | backend/tests/sync-v2-engine.test.ts。部分实现，普通异常中断 Scope 循环，Push 结果集合缺少完整性验证 |
| 服务端 | 已有 backend/src/routes/sync-v2.ts，scopes/plan/changes/snapshot/push/ack 及订阅绑定 | sync-v2-first-download-cost.test.ts 核对 ID，缺同版本内容校验 |
| 工作区 | 已有 sync/{workspaceScopes,workspaceOwnerTransfer,transferTags}.ts 与 v175/176，按当前个人快照全量证明 owner 迁移，旧意图冻结 | sync-v2-workspace-multidevice.test.ts，缺事故规模验证 |
| Web | 已有 frontend/src/lib/{syncEngine,offlineQueue,conflictResolution}.ts，远端优先，浏览器队列按账号隔离 | frontend/e2e/three-end-sync.spec.ts，隐私窗口或清浏览器数据会破坏离线保证 |
| Native | 已有 frontend/src/lib/{mobileSyncEngine,nativeLocalRepository,nativeAttachmentStore,mobileNoteSyncReceipt}.ts，独立 SQLite 与文件状态 | sync-v2-mobile-multidevice.test.ts，三个隔离库，系统后台行为未验证 |
| 协作与冲突 | 部分实现，backend/src/services/yjs.ts 和 sync/{localNoteBridge,conflict,resolve}.ts，先刷新房间再应用，历史保留，缺可信三方合并 | yjs-durability.test.ts、sync-v2-two-engines-contract.test.ts |
| 文件 | 部分实现，sync/blob.ts、routes/sync-v2-blob.ts 与 services/attachment-storage，HEAD、限并发、SHA-256，Buffer 峰值风险 | sync-v2-attachment-recovery.test.ts，S3 与真机未验证 |
| 恢复与升级 | 已有 backend/src/db/schema.ts 与迁移，Electron 打开前检查版本，Native 独立保护 | electron/__tests__/hotUpdateDatabaseGuard.test.js，回退前须还原匹配版本的完整备份 |
| 诊断 | 部分实现，routes/sync-local.ts 和 sync/diagnostics.ts，撤权导出与复制、目录修复预览 | sync-v2-attachment-diagnostics.test.ts，单篇收据不能从全局时间推导 |

## 实验室

backend/tests/sync-lab.ts 在临时目录创建服务端与桌面 SQLite，127.0.0.1 随机端口，固定种子 170，四层目录、标签、Markdown、长文及 JSON。团队、附件与三端的隔离实验复用上表独立套件。基准进程不接生产。故障注入见 sync-v2-wan-reliability、sync-v2-snapshot-resilience、sync-v2-mobile-multidevice、sync-v2-attachment-recovery。设备证据另计。
