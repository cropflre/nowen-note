# NOWEN 动效、响应式与性能参考（Motion, Responsive & Performance）

NOWEN 的动效兼顾**工具的敏捷脆爽**、**液态空间的顺滑连贯**与**恰到好处的灵动俏皮**。

---

## 1. 动效三层分级（Motion Hierarchy）

### Level A — 功能层（Functional）

除 `prefers-reduced-motion` 开启外始终保留：

- 弹窗、抽屉、Popover 的快启缓落与干脆退场。
- 激活标签与液态胶囊的平滑滑移。
- 折叠区块高度与透明度过渡。
- 拖拽反馈与即时按压微缩（`scale 0.97–0.98`）。
- 图标状态交换（loading → success / error）。

### Level B — 灵动精致层（Lively Polish）

桌面端 / 完整模式启用，移动端精简保留关键触觉：

- 卡片轻抬与 Spotlight 淡入。
- 悬停图标微动作（轻歪 `2–6deg`、轻探 `2px`、星标微旋）。
- 徽标/勾选/Toast 的**克制果冻微弹（gentle overshoot）**。
- 列表错峰入场（stagger，封顶 8–12 项）。
- 能量球 Dock 磁吸放大与状态脉冲环。
- 活跃进度条扫光（sheen）。

### Level C — 氛围与俏皮小剧场层（Atmosphere & Micro-Scenes）

仅完整模式及高表达区使用，Lite 模式与移动端默认降级或静态化：

- 慢漂浮柔焦极光光球（`10–20s`）。
- 极光呼吸、稀疏流星、卡片边缘流光（border beam）。
- 同步/空状态微叙事 SVG 小剧场（云朵浮晃、抛物线数据包、接包轻跳、四角星光闪烁）。

> **降级铁律**：Lite 模式保留 Level A，轻量保留 Level B 中低开销的按压与图标反馈，关闭大部分 Level C。

---

## 2. 双轨动效预设（Motion Presets）

统一 CSS 与 Framer Motion 的时间与曲线语义，避免组件里随手写零散时长。

### 2.1 时长与缓动（CSS / JS 同步）

```ts
export const NOWEN_DURATION = {
  instant: 0.08, // 按压、微小状态翻转
  fast: 0.14,    // 悬停、tooltip、popover、图标交换
  normal: 0.2,   // 菜单、弹窗、常规面板
  slow: 0.3,     // 侧边栏、大抽屉、卡片抬升
  scene: 0.5,    // Hero/区块入场
  theme: 0.6,    // 主题圆形扩散揭示
} as const

export const NOWEN_EASE = {
  /** 通用状态过渡 */
  standard: [0.2, 0, 0, 1] as const,
  /** 进入：快启缓落，轻盈顺手 */
  enter: [0.16, 1, 0.3, 1] as const,
  /** 高级长程入场（Hero / 大卡片） */
  premium: [0.22, 1, 0.36, 1] as const,
  /** 退出：加速离场，不挡下一步操作 */
  exit: [0.4, 0, 1, 1] as const,
  /** 灵动俏皮微弹（只弹一次、利落收尾，仅用于徽标/勾选/图标/气泡） */
  playful: [0.34, 1.56, 0.64, 1] as const,
} as const
```

### 2.2 弹簧预设（沉稳导引 vs 灵动微弹）

```ts
export const nowenMotion = {
  // —— 沉稳高频（接近临界阻尼，精准不晃） ——
  snappy: { type: 'spring', stiffness: 520, damping: 42, mass: 0.8 },
  layout: { type: 'spring', stiffness: 380, damping: 38, mass: 1 },
  liquidCapsule: { type: 'spring', stiffness: 220, damping: 32 },
  modal: { type: 'spring', stiffness: 300, damping: 25 },

  // —— 灵动跟手（略有呼吸感与惯性） ——
  dock: { type: 'spring', stiffness: 350, damping: 25 },
  magneticAttract: { type: 'spring', stiffness: 220, damping: 24 },
  magneticRelease: { type: 'spring', stiffness: 140, damping: 14, mass: 1.1 },

  // —— 俏皮点睛（轻微过冲 1 次，用于成功对勾、星标、Toast、小徽标） ——
  playfulPop: { type: 'spring', stiffness: 420, damping: 22, mass: 0.85 },
  iconHop: { type: 'spring', stiffness: 460, damping: 18, mass: 0.7 },
} as const
```

---

## 3. 入场与交互编排（Choreography）

### Hero 入场

- 容器：`opacity 0 + y 24 → visible`，`600–800ms`，`premium` 曲线。
- 时间：`opacity 0 + scale 0.94`，延迟 `150–200ms`。
- 叙事/俏皮问候：`opacity 0 + y 8`，延迟 `320–400ms`。
- 搜索胶囊：`opacity 0 + y 16`，延迟 `480–560ms`。
- **Lite 模式**：`y` 位移缩至 `10px`，时长 `400ms`，移除星光与装饰流光。

### 列表与 Bento 网格

- 单项：`opacity 0 + y 16 → visible`，`320–400ms`。
- Stagger 步长：`20–45ms`，超过 **8–12 项**立即封顶，后续项同步出现，禁止让第 50 个卡片等 2 秒。

### 悬停与按压（灵动不浮夸）

- 主 Bento 卡片：`translateY(-4px)`；高密度信息卡：`translateY(-2px)`；搜索胶囊：`translateY(-2px)`。
- 按压态（仅赋予交互按钮/卡片，不误伤普通列表行）：`scale(0.97)` 或 `scale(0.98)`，`80ms`。
- 图标俏皮呼应（随父级 `group-hover` 触发，选其一）：
  - 趣味/收藏/AI 图标：`rotate(8deg) scale(1.08)`
  - 方向/外链图标：朝目标方向平移 `2px`
  - 书签/功能图标井：微抬 `-2px` + 微倾 `-3deg`
- **禁止**在常规悬停上把大位移、大缩放、大旋转、重外发光全叠在一起。

### 校验失败与状态反馈

- 表单/密码校验失败：克制水平摇头 `x: [0, -8, 8, -6, 6, 0]`，`360ms`。
- 状态图标切换（加载 → 成功）：`scale 0.75 → 1` + `opacity 0 → 1` + `playfulPop`。

---

## 4. 俏皮微叙事小剧场动效原语（Micro-Scene Primitives）

用于同步等待、空状态、首次引导等高表达场景，所有关键帧均应仅操作合成层属性并附带降级：

| 原语 | 视觉语义 | 建议周期与曲线 |
|---|---|---|
| **Orb Drift（极光缓漂）** | 背景能量球缓慢游走呼吸 | `10–14s`，`ease-in-out`，`translate3d(±18px, ±14px, 0) scale(1.08)` |
| **Gentle Bob（轻盈浮晃）** | 云朵/悬浮物轻轻上下起伏并带微小倾角 | `3–3.5s`，`cubic-bezier(0.37, 0, 0.63, 1)`，`translateY(-6px) rotate(-1deg → 1.5deg)` |
| **Anticipation Hop（接物轻跳）** | 书桌/目标端接住元素时的挤压微弹 | `2.4s`，`premium`，关键帧中短促抬起 `-4px` + `scale(1.03)` → 落回 `scale(0.99)` → `1` |
| **Parabolic Arc（抛物线传递）** | 数据包/灵感沿二次贝塞尔弧线飞跃 | `2.1s`，优先 CSS `offset-path: path(...)`，必须配合 `@supports not (offset-path: ...)` 的 `translate3d` 兜底 |
| **Sparkle Twinkle（星光眨眼）** | 四角星光错峰明暗旋转 | `2.4–2.8s`，`scale(0.75 → 1.18) rotate(0 → 18deg)`，多颗星光设置不同 `animation-delay` |
| **Progress Sheen（液态扫光）** | 进度条表面的柔光掠过 | `1.6–2s`，`translateX(-120% → 260%)` |
| **Pulse Ring（呼吸脉冲环）** | 状态圆点向外扩散消散 | `1.9–2.6s`，`scale(0.85 → 1.85)`，`opacity 0.55 → 0` |

---

## 5. 指针驱动效果（Pointer-Driven Performance）

始终用 `requestAnimationFrame` + CSS 变量，禁止在 `pointermove` 中触发 React `setState`：

```ts
const raf = useRef(0)

function onPointerMove(event: React.PointerEvent<HTMLElement>) {
  cancelAnimationFrame(raf.current)
  raf.current = requestAnimationFrame(() => {
    const element = event.currentTarget
    const rect = element.getBoundingClientRect()
    element.style.setProperty('--spotlight-x', `${event.clientX - rect.left}px`)
    element.style.setProperty('--spotlight-y', `${event.clientY - rect.top}px`)
  })
}
```

---

## 6. 响应式断点与移动端策略

| 宽度 | 行为策略 |
|---|---|
| `< 640px` | 根字号可降至 `14px`；舒展视图单列；管理端表格转卡片；启用安全区底部能量球 Dock |
| `640–767px` | 书签/卡片 2–3 列；保留移动端底部导航与抽屉 |
| `768–1023px` | 启用桌面交互；4 列 Bento 基准；管理端常驻侧边栏 |
| `1024–1279px` | 6 列 Bento；标准卡片常为 4 列 |
| `>= 1280px` | 紧凑卡片可达 6 列；主体内容仍居中于 `max-w-6xl`（管理端至 `max-w-7xl`） |

### 移动端性能策略

- **关闭或静态化**：鼠标跟随极光、多个 `500–700px` 模糊动态光球、全卡片持续边缘流光、复杂 Dock 邻近放大、依赖 hover 的操作、长列表 stagger。
- **保留**：静态主题渐变、清晰玻璃质感、利落的抽屉与胶囊切换、按压微缩反馈（`scale 0.97`）、安全区底部导航、单个轻状态脉冲点、轻量静态/低开销小剧场。

---

## 7. 减弱动态（Reduced Motion）

全局兜底：

```css
@media (prefers-reduced-motion: reduce) {
  :root {
    --motion-duration-instant: 0ms;
    --motion-duration-fast: 0ms;
    --motion-duration-normal: 0ms;
    --motion-duration-slow: 0ms;
    --motion-scale-press: 1;
  }

  *, *::before, *::after {
    scroll-behavior: auto !important;
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
```

补充约束：

- Stagger 入场若使用 `animation-delay` + `backwards` 填充，必须在 `prefers-reduced-motion` 下显式 `animation: none !important`，避免元素在延迟期间隐身。
- 小剧场的浮晃、抛物线、扫光、星光在减弱动态下完全静止，改为静态清晰的插画与确定态进度条；JS 动画库启用 `<MotionConfig reducedMotion="user">`。

---

## 8. 主题圆形揭示、安全区与 Z-Index

### 主题切换圆形揭示

```css
@keyframes nowen-theme-reveal {
  from { clip-path: circle(0% at var(--origin-x, 50%) var(--origin-y, 50%)); }
  to { clip-path: circle(150% at var(--origin-x, 50%) var(--origin-y, 50%)); }
}
```

时长约 `600ms`，降级为 `400ms` 背景与文字色彩过渡。

### 安全区（Safe Area）

所有固定底部移动端控件必须包含：

```css
padding-bottom: max(8px, env(safe-area-inset-bottom));
```

主页面保留足够底部留白（如 `pb-32`），防止末尾内容被底部 Dock 遮挡。

### Z-Index 层级约定

- 氛围背景：`0` 或局部负层级
- 主内容：`10`
- 侧边栏 / Dock：`40–80`
- 菜单遮罩：`70`；移动端展开菜单：`80`
- 弹窗遮罩：`99`；弹窗主体：`100`
- Toast / Tooltip：`110+`
- 噪点纹理：仅当 `pointer-events: none` 时置于极高层

---

## 9. 最小验证矩阵

- `390×844` 移动端浅色 & 暗色
- `768×1024` 平板端
- `1440×900` 桌面端浅色 & 暗色
- 约 `600px` 矮视口弹窗滚动检查
- 壁纸开启态
- Lite 模式开启态
- `prefers-reduced-motion: reduce` 开启态
- 纯键盘焦点与 Tab 操作检查
