# NOWEN 设计系统参考（Design System Reference）

## 1. 语义 Token 模型

NOWEN 主题引擎将完整色板注入 CSS 变量，并在根节点切换 `.dark` / `.light`（或 `[data-theme]`）。所有组件与插画消费语义变量，确保同一套几何结构在 16 套主题下无缝切换。

### 必需语义变量

| 分组 | 变量名 |
|---|---|
| 品牌主色（Brand） | `--color-primary`, `--color-primary-light`, `--color-primary-dark` |
| 点缀强调（Accent） | `--color-accent`, `--color-accent-light` |
| 背景层级（Background） | `--color-bg-primary`, `--color-bg-secondary`, `--color-bg-tertiary`, `--color-bg-gradient` |
| 文本层级（Text） | `--color-text-primary`, `--color-text-secondary`, `--color-text-muted` |
| 边框线条（Border） | `--color-border`, `--color-border-light` |
| 玻璃材质（Glass） | `--color-glass`, `--color-glass-border`, `--color-glass-hover` |
| 高度阴影（Elevation） | `--color-shadow`, `--color-shadow-hover` |
| 能量光晕（Energy） | `--color-glow`, `--color-glow-secondary` |
| 灵动动效（Motion） | `--motion-duration-instant`, `--motion-duration-fast`, `--motion-duration-normal`, `--motion-duration-slow`, `--motion-ease-standard`, `--motion-ease-enter`, `--motion-ease-exit`, `--motion-ease-playful`, `--motion-scale-press` |

兼容别名如 `--gradient-1`、`--gradient-2` 可继续映射到主色与点缀色，但新代码应优先使用 `--color-*` 与 `--motion-*` 契约。

---

## 2. 默认 Deep Space（深空暗色）色板

```css
--color-primary: #667eea;
--color-primary-light: #818cf8;
--color-primary-dark: #4f46e5;
--color-accent: #06b6d4;
--color-accent-light: #22d3ee;
--color-bg-primary: #0a0a0a;
--color-bg-secondary: #0f0f12;
--color-bg-tertiary: #171720;
--color-bg-gradient: radial-gradient(ellipse 80% 50% at 50% -20%, rgba(102, 126, 234, 0.15), transparent);
--color-text-primary: rgba(255, 255, 255, 0.95);
--color-text-secondary: rgba(255, 255, 255, 0.72);
--color-text-muted: rgba(255, 255, 255, 0.45);
--color-border: rgba(255, 255, 255, 0.1);
--color-border-light: rgba(255, 255, 255, 0.05);
--color-glass: rgba(23, 23, 32, 0.5);
--color-glass-border: rgba(255, 255, 255, 0.1);
--color-glass-hover: rgba(255, 255, 255, 0.05);
--color-shadow: none;
--color-shadow-hover: none;
--color-glow: rgba(102, 126, 234, 0.5);
--color-glow-secondary: rgba(6, 182, 212, 0.4);
```

---

## 3. 默认 Solar Clarity（晴空白昼）色板

```css
--color-primary: #3b82f6;
--color-primary-light: #60a5fa;
--color-primary-dark: #2563eb;
--color-accent: #6366f1;
--color-accent-light: #818cf8;
--color-bg-primary: #fafafa;
--color-bg-secondary: #ffffff;
--color-bg-tertiary: #f4f4f5;
--color-bg-gradient: radial-gradient(ellipse 100% 80% at 0% 0%, rgba(219, 234, 254, 0.5), transparent 50%);
--color-text-primary: #171717;
--color-text-secondary: #525252;
--color-text-muted: #a3a3a3;
--color-border: rgba(0, 0, 0, 0.08);
--color-border-light: rgba(0, 0, 0, 0.04);
--color-glass: rgba(255, 255, 255, 0.85);
--color-glass-border: rgba(0, 0, 0, 0.05);
--color-glass-hover: rgba(255, 255, 255, 0.95);
--color-shadow: 0 1px 3px rgba(0,0,0,0.04), 0 8px 30px rgba(0,0,0,0.04);
--color-shadow-hover: 0 4px 12px rgba(0,0,0,0.06), 0 20px 40px rgba(0,0,0,0.08);
--color-glow: rgba(59, 130, 246, 0.15);
--color-glow-secondary: rgba(99, 102, 241, 0.1);
```

---

## 4. 十六套主题色板索引

包含 8 套深空暗色主题与 8 套晴空浅色主题。裁剪实现时可沿用默认契约推导其余次级变量。

### 暗色主题（Deep Space Family）

| ID | 名称 | Primary | Accent | 底色 |
|---|---|---:|---:|---:|
| `nebula` | 星云夜空 | `#667eea` | `#06b6d4` | `#0a0a0a` |
| `aurora` | 极光幻影 | `#a855f7` | `#f472b6` | `#09090b` |
| `ocean` | 深海迷境 | `#0ea5e9` | `#2dd4bf` | `#020617` |
| `forest` | 暗夜森林 | `#22c55e` | `#a3e635` | `#030806` |
| `volcano` | 熔岩灼烧 | `#ef4444` | `#f97316` | `#0c0404` |
| `cyber` | 赛博朋克 | `#eab308` | `#84cc16` | `#0a0a08` |
| `midnight` | 午夜爵士 | `#6366f1` | `#d4a574` | `#060614` |
| `glacier` | 冰川极光 | `#67e8f9` | `#c4b5fd` | `#050a0e` |

### 浅色主题（Solar Clarity Family）

| ID | 名称 | Primary | Accent | 底色 |
|---|---|---:|---:|---:|
| `daylight` | 晴空白昼 | `#3b82f6` | `#6366f1` | `#fafafa` |
| `sunrise` | 日出暖阳 | `#f97316` | `#f59e0b` | `#fffbf7` |
| `sakura` | 樱花粉黛 | `#ec4899` | `#f43f5e` | `#fdf4f8` |
| `mint` | 薄荷清新 | `#10b981` | `#14b8a6` | `#f5fdf9` |
| `peach` | 蜜桃甜心 | `#f97066` | `#fb923c` | `#fff8f6` |
| `lavender` | 薰衣草梦 | `#8b5cf6` | `#c084fc` | `#faf8ff` |
| `cloud` | 云端漫步 | `#64748b` | `#0ea5e9` | `#f8fafc` |
| `amber` | 琥珀暖光 | `#d97706` | `#92400e` | `#fefcf3` |

---

## 5. 字体系统（Type System）

### 字体族

```css
--font-ui: Inter, system-ui, -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", sans-serif;
--font-editorial: "Playfair Display", Georgia, "Songti SC", serif;
--font-technical: "JetBrains Mono", "Fira Code", ui-monospace, monospace;
```

### 排版角色

| 角色 | 建议样式 |
|---|---|
| Hero 时间 | `30–48px`，`600`，等宽字体，紧字距，等宽数字 |
| Hero 元信息 | `14–16px`，大写，`0.2em` 字距 |
| 叙事问候 / 俏皮主句 | `16–20px`（Hero）或 `14px`（过场气泡），`500`，Hero 可用衬线体，气泡可用主题主色提亮 |
| 区块标题 | `20px`，`500` |
| 卡片标题 | `14–16px`，`500`，单行截断 |
| 卡片正文 / 功能副文案 | `12–14px`，muted，`1.25rem` 行高 |
| 微标签 / 胶囊步骤 | `10–12px`，`500` |
| 遥测 / 进度计数 | 等宽字体 + `font-variant-numeric: tabular-nums` |

---

## 6. 圆角与形状系统（Shape System）

| 元素 | 圆角 |
|---|---:|
| 微徽标 / `kbd` | `4–6px` |
| 图标井 / 小按钮 / 步骤小卡 | `8–12px` |
| 输入框 / 工具栏胶囊组 | `12px` |
| 标准 Bento 卡片 | `16px` |
| 重点面板 / 同步小剧场大卡 / 准入卡 | `24px` |
| 状态气泡胶囊 / 进度条 / 能量球 | `9999px` |

主界面视觉锚点应明确落在 `12px` 和 `16px`；`24px` 留给较大的独立容器；`9999px` 胶囊用于状态点、进度条、俏皮小徽标与能量球，带来柔和灵动感。

---

## 7. 间距体系（Spacing System）

严格遵循 `4px` 基础网格：

- `4px`：图标与文字微间距
- `8px`：紧凑控件间距
- `12px`：卡片内部元素与工具栏间距
- `16px`：默认 Bento 网格间距
- `20px`：标准卡片内边距
- `24px`：大卡片或弹窗头部内边距
- `32px`：超大展示卡片内边距
- `48px`：主区块间隔
- `64px`：Hero 底部留白
- `80px`：Hero 顶部留白

---

## 8. 表面层级（Surface Hierarchy）

1. **画布（Canvas）** — `--color-bg-primary` + 主题氛围渐变。
2. **区块分组（Section）** — 通常透明，用留白与标题构建层级。
3. **主卡片（Primary Card）** — 玻璃表面 + `16px` 圆角 + 细边框 + Spotlight/抬升阴影。
4. **嵌套控件井（Nested Control Well）** — `--color-bg-tertiary`，`8–12px` 圆角，用于图标井、步骤条、胶囊开关槽。
5. **浮层（Overlay）** — `--color-bg-secondary`，更清晰的边框与双层柔和阴影（popover / dialog）。
6. **活跃能量态（Active Energy）** — 低透明度主色/点缀色填充 + 微光或柔和漫射阴影。

> 禁止在同一容器内连续嵌套多层同样强度的毛玻璃；内层应切换至 `--color-bg-tertiary` 或更通透的边框层级。

---

## 9. 灵动与俏皮的色彩纪律（Playful Visual Color Rules）

为了让俏皮元素（微叙事 SVG 插画、星光点缀、扫光进度条、状态胶囊）自然融进 16 套主题而不显突兀，遵循以下规则：

1. **插画主题联动优先**
   - 描边与高光优先用 `var(--color-primary)`、`var(--color-accent)` 与 `color-mix(in srgb, var(--color-primary) 24%, transparent)` 混色，不写死高饱和卡通色。
   - 插画底座光晕透明度控制在 `0.18–0.28`，浅色更柔和、暗色偏微光。
2. **双色渐变能量条**
   - 活跃进度条或 AI 能量条可用主色到点缀色的温和线性渐变：
     ```css
     background: linear-gradient(
       90deg,
       var(--color-primary),
       color-mix(in srgb, var(--color-primary) 55%, var(--color-accent))
     );
     ```
   - 表面叠加半透明白色斜光扫过（`rgba(255, 255, 255, 0.45)`），呈现“流动的液态能量”而非刺眼霓虹。
3. **星光与微点缀（Sparkles）**
   - 单场景最多 2–4 颗四角星光，尺寸 `8–14px`，主色与点缀色交替，透明度 `0.45–0.85`，节奏错开。
4. **胶囊状态色统一**
   - 进行中：主色 `10–12%` 底 + `30–40%` 边框 + 主色字。
   - 已完成：翠绿 `10%` 底 + `25%` 边框 + 亮暗适配绿字（浅色 `#059669`，暗色 `#34d399`）。
   - 等待中：`--color-bg-tertiary` + `--color-text-muted`。

---

## 10. 标签与状态色

### 稳定哈希标签色板

基于标签名稳定哈希分配以下语义低透明模型（`0.12` 背景 / 高可读文字 / `0.25` 边框）：

- Blue：`rgba(59,130,246,0.12)` / `rgb(96,165,250)` / `rgba(59,130,246,0.25)`
- Emerald：`rgba(16,185,129,0.12)` / `rgb(52,211,153)` / `rgba(16,185,129,0.25)`
- Amber、Red、Violet、Pink、Cyan、Lime 同理（浅色模式文字适当加深以保证 AA 对比度）。

几何规范：`px-1.5 py-0.5`、`6px` 圆角、`10px` 字号、medium、最大宽约 `80px` 并截断。

### 状态色表

| 状态 | Dark | Light |
|---|---|---|
| 正常遥测 / 信息 | `#06b6d4` | `#0891b2` |
| 成功 / 在线 / 完成 | `#22c55e` | `#16a34a` |
| 警告 / 重试 | `#f59e0b` | `#ea580c` |
| 危险 / 报错 | `#ef4444` | `#dc2626` |
| 隐私锁徽标 | 琥珀半透明 | 高对比棕/琥珀 |

---

## 11. 壁纸模式可读性

使用双层柔和文字投影，而非单一生硬黑边：

```css
text-shadow:
  0 1px 3px rgba(0, 0, 0, 0.8),
  0 0 12px rgba(0, 0, 0, 0.4);
```

正文下方增加可调透明度的暗色渐变遮罩，保证任何壁纸下主标题、俏皮问候与搜索胶囊均清晰可读。
