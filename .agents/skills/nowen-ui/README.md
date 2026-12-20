# NOWEN UI Skill（v2.0.0）

NOWEN 产品家族全站 UI 设计与实现 Skill：在 **Deep Space（深空暗色）** 与 **Solar Clarity（晴空白昼）** 的克制高级底色上，融合 **灵动微物理交互（Lively Fluidity）** 与 **恰到好处的俏皮巧思（Playful Charm）**。

## 目录结构

- `SKILL.md` — 主规范（品牌美学公式、灵动与俏皮表达预算、Token 契约、组件清单、动效纪律与验收标准）。
- `references/design-system.md` — 语义色板、16 套主题、排版、圆角、表面层级与俏皮插画配色规则。
- `references/component-recipes.md` — Bento、Spotlight、能量球 Dock、小剧场空状态/同步过场、管理端与表单组件配方。
- `references/motion-responsive.md` — 双轨动效预设、灵动俏皮微叙事原语、响应式断点、Lite 模式与减弱动态降级。
- `references/source-map.md` — 规范演进来源与维护说明。
- `assets/nowen-ui-tokens.css` — 开箱即用的语义颜色、动效 Token 与灵动关键帧起步样式。
- `examples/NowenCard.tsx` — 主题联动 Spotlight 灵动卡片示例组件。

## 使用方式

将 `nowen-ui` 目录置于你的 Coding Agent 技能目录中（本项目同时维护 `.agents/skills/nowen-ui` 与 `.claude/skills/nowen-ui` 镜像），在改动 UI 前要求 Agent 先阅读 `SKILL.md`。

示例提示词：

```text
使用 nowen-ui skill 重构这个页面。
保留现有框架和业务逻辑，落实 Deep Space / Solar Clarity 双模式语义 Token、
灵动微交互与克制的俏皮巧思、响应式适配、Lite 与 reduced-motion 降级，并按 SKILL.md 完成验收。
```

## 边界说明

本 Skill 仅提炼视觉、交互与动效语言，不包含任何业务 API、数据库结构或私有数据。
