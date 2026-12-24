# 核心路径性能回归

大库耗时、内存和流量的实测基线见 [v1.6.7 深度性能优化](./v1.6.7-deep-optimization.md)。

在已安装前后端依赖的仓库根目录执行以下命令。后端测试使用临时 SQLite 数据库，better-sqlite3 需要与当前 Node.js 版本兼容。

```sh
npm --prefix frontend run perf:baseline
(cd backend && node --import tsx --import ./tests/setup-db-isolation.ts --test tests/note-list-recent-limit.test.ts)
node --test scripts/tests/release-ci-coverage.test.mjs
```

[Frontend Loading Performance CI](../../.github/workflows/frontend-loading-performance-ci.yml) 在相关文件推送至 main、release/** 或发起 PR 时运行，也支持手动触发。前端用例串行执行，便于比较同类运行器上的结果。工作流还会执行生产构建、首屏包体预算检查和浏览器启动测试。

| 路径 | 失败条件举例 |
| --- | --- |
| 启动与 API | 重复读取没有合并，切换账号或工作区后沿用旧请求 |
| 列表 | 1 万或 5 万篇模拟笔记在 600 像素高的窗口首屏或定位末条时挂载超过 32 行，或定位重复请求列表及分享状态 |
| 离线与分页 | IndexedDB 分页全表读取、跨账号续页、摘要覆盖完整正文，或 SQLite 查询计划未使用个人列表覆盖索引 |
| 知识树 | 1 万节点建树、筛选、排序和后代查询合计超过 2.5 秒 |
| 编辑器 | 首屏同步运行拆分分析，1 万或 10 万字长文末尾连续输入重建首段，或自动保存重复、丢字、串到另一篇笔记 |

在 Actions 的 `frontend-loading-report-<提交 SHA>` 归档中查看 `performance-baseline.json` 和构建报告，保留 14 天。用例耗时包含测试环境和断言开销，比较时请使用相同运行环境并多次复测。列表和长文用例在 jsdom 中运行，检查渲染工作量和数据正确性。真实输入延迟、磁盘升级和整库遍历需按[性能验收记录](../releases/v1.6.7-performance.md)另行测量。

## 启动实际下载的脚本

`verify:bundle` 只统计入口文件的静态引用。启动真正下载的脚本用生产构建和真实浏览器测量，上限写在 `frontend/e2e/startup-scripts-budget.json`：

```sh
npm --prefix frontend run build
(cd frontend && npx playwright test --config playwright.startup-scripts.config.ts)
```

同一份用例还会逐个打开 15 个内置模块，并确认隐藏的模块在启动时不下载代码、不请求接口。模块清单在 `frontend/src/lib/builtinModules.ts`。
