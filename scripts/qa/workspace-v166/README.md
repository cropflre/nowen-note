# 工作区删除/历史队列恢复验收（1.6.6 → 1.6.7）

只使用合成数据。不读取生产用户数据库、不清空真实 Outbox。历史报告的 2076 待同步、29 冲突，其中撤权空间 370/27，仅用于确定数量；不声称复制了用户原始数据。

需要两个隔离源码检出（正式 `v1.6.6` 和待测候选）、各自能运行匹配 SQLite ABI 的 Node.js/tsx（Electron 安装依赖可使用 ELECTRON_RUN_AS_NODE=1）。下列命令从已安装依赖的候选仓库运行；先把 LEGACY_ROOT 配为正式 v1.6.6 的独立检出：

```sh
export LEGACY_ROOT=/absolute/path/to/v1.6.6
export CANDIDATE_ROOT="$(pwd)"
QA=$(mktemp -d /tmp/nowen-workspace-legacy-fixture.XXXXXX)
mkdir "$QA/home"
export TMPDIR="$QA" HOME="$QA/home" NODE_ENV=test NOWEN_LOCAL_FIRST_SYNC_V2=1
export DB_PATH="$QA/legacy-server.db"
node --import "$LEGACY_ROOT/backend/node_modules/tsx/dist/loader.mjs" "$CANDIDATE_ROOT/scripts/qa/workspace-v166/seed.mts"
cp "$QA/legacy-local.db" "$QA/upgrade-baseline.db"
export DB_PATH="$QA/upgrade-baseline.db" LEGACY_FIXTURE="$QA/legacy-local.db" FIXTURE_JSON="$QA/fixture.json"
node --import "$CANDIDATE_ROOT/backend/node_modules/tsx/dist/loader.mjs" "$CANDIDATE_ROOT/scripts/qa/workspace-v166/upgrade.mts"
```

Mac 使用 Electron ABI 时，将上述 node 命令替换为 `ELECTRON_RUN_AS_NODE=1 "$CANDIDATE_ROOT/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"`。

验收：在真实 v1.6.6 schema 164 生成旧数据，3 级目录、软删除父节点、倒序创建时间；删除工作区及复制个人空间均复现 NOTEBOOK_PARENT_NOT_FOUND；升级至候选实际最新 schema，待同步记录及双方冲突、正文的哈希保持一致。后续端到端修复测试另核查新的删除、复制、恢复及实际同步的后果。

确认候选实现后，使用两份原始库的副本，直接调用真实 Hono 路由（仅本机进程）：

```sh
cp "$QA/legacy-server.db" "$QA/delete-test.db"
DB_PATH="$QA/delete-test.db" node --import "$CANDIDATE_ROOT/backend/node_modules/tsx/dist/loader.mjs" "$CANDIDATE_ROOT/scripts/qa/workspace-v166/recovery.mts" delete
cp "$QA/legacy-local.db" "$QA/recovery-test.db"
DB_PATH="$QA/recovery-test.db" node --import "$CANDIDATE_ROOT/backend/node_modules/tsx/dist/loader.mjs" "$CANDIDATE_ROOT/scripts/qa/workspace-v166/recovery.mts" recover
```

### 完整同步回归
分别以两份独立的历史库副本运行：

```sh
for mode in deleted live; do
  RUN=$(mktemp -d /tmp/nowen-workspace-legacy-fixture.XXXXXX)
  mkdir "$RUN/home"
  cp "$QA/legacy-server.db" "$RUN/convergence-server.db"
  cp "$QA/legacy-local.db" "$RUN/convergence-local.db"
  TMPDIR="$RUN" HOME="$RUN/home" DB_PATH="$RUN/convergence-server.db" FIXTURE_JSON="$QA/fixture.json" \
    node --import "$CANDIDATE_ROOT/backend/node_modules/tsx/dist/loader.mjs" "$CANDIDATE_ROOT/scripts/qa/workspace-v166/convergence.mts" "$mode"
done
```

`live` 分支的合成父目录在两端恢复为非删除状态，其他数据完全一致；原本 1706 个个人修改及 370 个已证明迁回本人的修改都必须真实上传，不能伪造 ACK。旧撤权队列和冲突仍作为冻结历史保留。`deleted` 分支必须保留回收站状态，个人 1706 条可上传修改收敛，370 条涉及已删除目录的真实正文差异保留冲突双方，不能静默复活或覆盖。服务端和客户端均使用真实 SyncEngine 与 Hono 路由（进程内，无公网服务）。
