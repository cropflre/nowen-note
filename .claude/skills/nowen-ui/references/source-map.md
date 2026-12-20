# 规范演进与来源说明（Source Map）

## 1. 基础视觉语言来源

- 仓库：`cropflre/NOWEN`
- 分支：`main`
- 提交：`c2e0a631e2d78a1dfe0e81ff32a81e259631fe16`（`v0.1.4`）

| 源模块 | 提炼内容 |
|---|---|
| `src/index.css` | 全局字体、默认 Token、暗/亮模式材质、玻璃、Spotlight、光晕、骨架屏、滚动条与响应式字号 |
| `tailwind.config.js` | 语义化 Tailwind 映射、字体族、阴影/光晕与关键帧词表 |
| `src/hooks/useTheme.tsx` | 16 套主题色板、Token 注入、暗/亮切换与圆形扩散揭示 |
| `src/App.tsx` | 页面壳层、最大宽度、区块韵律、Bento 组合、密度视图、双端 Dock 与壁纸层 |
| `src/components/home/HeroSection.tsx` | Hero 排版比例、时间/日期层级、叙事问候、壁纸文字投影与入场节奏 |
| `src/components/home/SearchHint.tsx` | 搜索命令胶囊、流光描边、快捷键徽标与 Lite 降级 |
| `src/components/ui/bento-grid.tsx` | 6 列响应式 Bento 几何与跨度规则 |
| `src/components/ui/spotlight-card.tsx` | 卡片几何、跟手 Spotlight、边缘流光、悬停/按压与轻量模式 |
| `src/components/ui/aurora-background.tsx` | Deep Space / Solar Clarity 极光氛围层、跟手背景、缓漂光球与移动端精简 |
| `src/components/ui/floating-dock.tsx` | 桌面可拖拽折叠能量球 Dock、持久化与视口边界约束 |
| `src/components/ui/mobile-floating-dock.tsx` | 移动端安全区底部栏、向上绽放菜单、子菜单与触觉反馈 |
| `src/components/admin/AdminSidebar.tsx` | 能量侧边栏、共享布局液态激活胶囊、微磁吸与移动端抽屉 |
| `src/pages/Admin.tsx` | 响应式表格/卡片切换、胶囊工具栏、选择与拖拽模式 |
| `src/components/AddBookmarkModal.tsx` | 弹窗骨架、独立滚动体、输入原语、AI 能量动作与折叠分区 |
| `src/components/SystemMonitorCard.tsx` | 遥测等宽排版、状态色、数据能量提示 |

## 2. v2.0.0 演进（灵动与俏皮体系）

结合 `nowen-note` 实际产品演进沉淀，补充并统一了以下能力：

| 源模块（`nowen-note`） | 提炼内容 |
|---|---|
| `frontend/src/motion.css` & `frontend/src/lib/motion.ts` | 高频交互双轨时长（`80 / 140 / 200 / 300ms`）、快启缓落/干脆退出曲线、`.nowen-press` 触觉微缩与 `<MotionConfig reducedMotion="user">` 降级纪律 |
| `frontend/src/loading-experience.css` & `frontend/src/components/DesktopOfflineSyncGate.tsx` | 俏皮微叙事 SVG 小剧场（浮晃、抛物线 `offset-path` + `@supports` 兜底、接物轻跳、星光闪烁）、扫光进度条、呼吸脉冲胶囊与「俏皮气泡 + 事实副文案」双层文案范式 |

## 3. 边界与更新流程

本 Skill 仅沉淀**视觉、动效、交互与体验规范**，不包含业务 API、数据库结构或私人数据。

当产品 UI 有较大版本演进时：

1. 核对语义色板与动效 Token 是否变更，优先更新 `assets/nowen-ui-tokens.css` 与 `references/design-system.md`。
2. 同步补充新的动效原语或组件配方至 `references/motion-responsive.md` 与 `references/component-recipes.md`。
3. 校验 `.agents/skills/nowen-ui/` 与 `.claude/skills/nowen-ui/` 镜像完全一致。
