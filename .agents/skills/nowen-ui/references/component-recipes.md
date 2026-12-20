# NOWEN 组件配方（Component Recipes）

以下为结构、层级与灵动俏皮交互的参考配方，而非僵化拷贝；落地时应保留几何、Token 与交互节奏，按业务替换数据与文案。

---

## 1. 页面壳层（Page Shell）

```tsx
export function NowenPageShell({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-screen px-4 sm:px-6 lg:px-8 pb-32">
      <div className="max-w-6xl mx-auto">{children}</div>
    </main>
  )
}
```

管理端宽表格或图表在确有必要时可放宽至 `max-w-7xl`。

---

## 2. Hero 区块（含俏皮问候位）

结构顺序：时间 → 日期与农历/节气徽标 → 可选天气 → 叙事或俏皮问候语 → 搜索命令胶囊。

```tsx
<section className="pt-20 pb-16 text-center relative">
  <div className="mb-8">
    <div className="text-3xl sm:text-4xl lg:text-5xl font-semibold tracking-tighter font-mono tabular-nums text-[var(--color-text-primary)]">
      09:41
    </div>
    <div className="mt-3 flex flex-wrap items-center justify-center gap-2 text-base uppercase tracking-[0.2em] text-[var(--color-text-muted)]">
      <span>Friday, July 10</span>
      <span className="px-2 py-0.5 rounded-md text-sm normal-case tracking-normal bg-[var(--color-bg-tertiary)] text-[var(--color-text-secondary)]">
        六月廿六
      </span>
    </div>
  </div>

  {/* 叙事或轻俏皮问候：保留固定最小高度防止轮播抖动 */}
  <h1 className="min-h-[3.5em] mb-8 flex items-center justify-center text-base sm:text-lg lg:text-xl font-serif font-medium tracking-wide text-[var(--color-text-secondary)]">
    把界面留白给灵感，剩下的交给我来收好。
  </h1>

  <SearchTrigger />
</section>
```

---

## 3. 搜索命令胶囊（Search Trigger）

搜索入口不是笨重的通栏输入框，而是轻盈诱人的命令胶囊，悬停微抬、图标轻动：

```tsx
<button
  type="button"
  className="group nowen-press inline-flex items-center gap-3 px-6 py-3.5 rounded-xl border bg-[var(--color-glass)] border-[var(--color-glass-border)] transition-all duration-200 hover:-translate-y-0.5 hover:border-[var(--color-primary)]/40"
>
  <Search className="w-4 h-4 text-[var(--color-text-muted)] transition-transform duration-200 group-hover:scale-110 group-hover:-rotate-6 group-hover:text-[var(--color-primary)]" />
  <span className="tracking-wide text-[var(--color-text-muted)]">找找笔记、标签或刚刚闪过的念头…</span>
  <kbd className="ml-2 px-2 py-1 rounded text-xs font-mono flex items-center gap-1 bg-[var(--color-bg-tertiary)] border border-[var(--color-border-light)] text-[var(--color-text-muted)]">
    ⌘ K
  </kbd>
</button>
```

完整模式可加 3 秒慢速流光描边；Lite 模式使用静态边框。

---

## 4. 分区标题与灵动状态胶囊

### 分区标题

```tsx
<div className="flex items-center gap-3 mb-6">
  <div className="relative">
    <Pin className="w-5 h-5 text-amber-400" />
    <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
  </div>
  <h2 className="text-xl font-medium tracking-wide text-[var(--color-text-primary)]">常去角落</h2>
  <span className="text-sm font-mono tabular-nums text-[var(--color-text-muted)]">12</span>
  <div className="ml-auto">...</div>
</div>
```

### 顶部灵动状态徽标（带呼吸脉冲环）

```tsx
<span className="inline-flex items-center gap-2 rounded-full border border-[var(--color-border)] bg-[var(--color-bg-secondary)]/90 px-3 py-1 text-xs font-medium text-[var(--color-text-secondary)] shadow-sm">
  <span className="relative flex h-2 w-2" aria-hidden="true">
    <span className="nowen-pulse-ring absolute inline-flex h-full w-full rounded-full bg-[var(--color-primary)]" />
    <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--color-primary)]" />
  </span>
  <span>正在轻声同步中</span>
</span>
```

---

## 5. Bento 网格

```tsx
<div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4 auto-rows-[minmax(60px,auto)]">
  <div className="md:col-span-2 row-span-2">核心小组件</div>
  <div className="col-span-1 row-span-1">标准卡片</div>
</div>
```

跨度纪律：普通条目 `1×1`；小型监控 `2×1`；详细组件 `2×2`；`3–4` 列大卡仅用于高信息密度主模块。

---

## 6. Spotlight 灵动卡片原语

```tsx
function SpotlightCard({ children, interactive = true }: Props) {
  return (
    <div
      className={cn(
        "group relative overflow-hidden rounded-2xl p-5 backdrop-blur-xl",
        "border border-[var(--color-glass-border)] bg-[var(--color-glass)]",
        "transition-all duration-300",
        interactive && "cursor-pointer hover:-translate-y-1 active:scale-[0.98]"
      )}
      style={{ boxShadow: "var(--color-shadow)" }}
    >
      <div className="pointer-events-none absolute -inset-px hidden rounded-2xl opacity-0 transition-opacity duration-300 dark:block group-hover:opacity-100 spotlight-layer" />
      <div className="relative z-10">{children}</div>
    </div>
  )
}
```

Spotlight 径向光层：

```css
.spotlight-layer {
  background: radial-gradient(
    600px circle at var(--spotlight-x, 50%) var(--spotlight-y, 50%),
    color-mix(in srgb, var(--color-primary) 18%, transparent),
    transparent 42%
  );
}
```

通过 RAF 节流的 `onPointerMove` 更新 `--spotlight-x` / `--spotlight-y`。

---

## 7. 书签 / 条目卡片（带图标微响应）

### 标准 / 舒展模式

```tsx
<div className="relative flex h-full flex-col">
  <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--color-bg-tertiary)] transition-transform duration-200 ease-[var(--motion-ease-playful)] group-hover:-translate-y-0.5 group-hover:-rotate-3">
    <Icon className="h-5 w-5 text-[var(--color-primary)]" />
  </div>
  <h3 className="mb-1 line-clamp-1 font-medium text-[var(--color-text-primary)]">标题</h3>
  <p className="line-clamp-2 flex-1 text-sm text-[var(--color-text-muted)]">简介或域名</p>
  <TagRow />
</div>
```

### 紧凑模式

```tsx
<div className="relative flex h-full flex-row items-center gap-3">
  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--color-bg-tertiary)] transition-transform duration-200 group-hover:scale-105">...</div>
  <div className="min-w-0 flex-1">
    <h3 className="line-clamp-1 text-sm font-medium text-[var(--color-text-primary)]">标题</h3>
    <p className="line-clamp-1 text-xs text-[var(--color-text-muted)]">简短描述</p>
  </div>
</div>
```

隐私条目在右上角放置小巧琥珀锁徽标，不使用大块警告条。

---

## 8. 灵动俏皮小剧场卡（Empty / Onboarding / Sync Gate）

适用于空状态、首次引导、离线同步搬家等高表达场景：由**柔和背景极光球 + 顶部状态胶囊 + 主题联动 SVG 小剧场 + 双层文案（俏皮主句 + 清晰事实副句）+ 胶囊步骤条 + 扫光进度条**组成。

```tsx
<section
  role="status"
  className="relative z-10 w-full max-w-lg rounded-3xl border border-[var(--color-glass-border)] bg-[var(--color-glass)] p-6 sm:p-8 backdrop-blur-xl"
  style={{ boxShadow: "var(--color-shadow-hover)" }}
>
  {/* 1. 顶部呼吸胶囊 */}
  <div className="mb-3 flex justify-center">
    <StatusEnergyPill label="离线副本准备中" active />
  </div>

  {/* 2. 轻量主题联动 SVG 小剧场（务必 aria-hidden="true"） */}
  <div className="relative mx-auto flex h-28 max-w-[300px] items-center justify-center select-none" aria-hidden="true">
    <div
      className="pointer-events-none absolute inset-x-10 top-4 bottom-2 rounded-full blur-2xl opacity-25"
      style={{ background: "var(--color-primary)" }}
    />
    {/* 内部元素可组合 .nowen-bob / .nowen-sparkle / 弧线移动 / 接包轻跳 */}
    <svg viewBox="0 0 260 112" className="relative z-10 h-full w-full overflow-visible" fill="none">
      ...
    </svg>
  </div>

  {/* 3. 双层文案：俏皮陪伴 + 事实清晰 */}
  <div className="mt-2 space-y-2 text-center">
    <h1 className="text-xl font-semibold tracking-tight text-[var(--color-text-primary)]">
      正在把笔记搬到本地书桌
    </h1>
    <p className="min-h-[1.5rem] text-sm font-medium text-[var(--color-primary)]">
      小包裹正坐着滑翔伞赶路，马上就能断网畅写～
    </p>
    <p className="text-xs leading-relaxed text-[var(--color-text-muted)]">
      首次同步完成后将自动切入本地高速读写模式，期间可安心等待。
    </p>
  </div>

  {/* 4. 四步小旅程胶囊（可选） */}
  <div className="mt-5 grid grid-cols-4 gap-1.5" aria-hidden="true">
    {steps.map((step, i) => (
      <div key={step.key} className="flex items-center justify-center gap-1 rounded-xl border px-2 py-1.5 text-[11px] font-medium">
        <span>{step.done ? "✓" : step.current ? "●" : i + 1}</span>
        <span className="truncate">{step.label}</span>
      </div>
    ))}
  </div>

  {/* 5. 液态扫光进度条 */}
  <div className="mt-5 space-y-2.5 rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-tertiary)]/75 p-4">
    <div className="flex items-center justify-between text-xs">
      <span className="font-medium text-[var(--color-text-secondary)]">拉取正文与附件</span>
      <span className="rounded-full bg-[var(--color-primary)]/12 px-2.5 py-0.5 font-mono font-semibold tabular-nums text-[var(--color-primary)]">
        68%
      </span>
    </div>
    <div role="progressbar" aria-valuenow={68} aria-valuemin={0} aria-valuemax={100} className="relative h-2.5 overflow-hidden rounded-full bg-[var(--color-border)]">
      <div
        className="relative h-full overflow-hidden rounded-full transition-[width] duration-500 ease-out"
        style={{
          width: "68%",
          background: "linear-gradient(90deg, var(--color-primary), color-mix(in srgb, var(--color-primary) 55%, var(--color-accent)))",
        }}
      >
        <span
          className="nowen-sheen absolute inset-y-0 left-0 w-1/2 rounded-full"
          style={{ background: "linear-gradient(90deg, transparent, rgba(255,255,255,0.45), transparent)" }}
        />
      </div>
    </div>
  </div>
</section>
```

> 若切入失败/鉴权过期态：小剧场立即静止并切警告色，隐藏俏皮卖萌句，直接展示明确原因与可点击的恢复按钮。

---

## 9. 视图切换与灵动状态交换按钮

### 视图模式胶囊

```tsx
<div className="flex items-center gap-0.5 rounded-lg p-0.5 bg-[var(--color-bg-tertiary)]">
  {modes.map(({ id, Icon, label }) => (
    <button
      key={id}
      type="button"
      aria-label={label}
      className="nowen-press rounded-md p-1.5 transition-all duration-150"
      style={{
        background: active === id ? "var(--color-glass)" : "transparent",
        color: active === id ? "var(--color-text-primary)" : "var(--color-text-muted)",
      }}
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  ))}
</div>
```

桌面完整模式优先用 Framer Motion `layoutId` 让激活底片如液体滑移。

### AI 魔法动作与成功微弹

- 低透明紫青渐变背景 + 细紫边框 + 渐变文字或图标。
- 悬停时 `Sparkles` 轻旋 `12deg`；进行中平稳旋转；完成后图标以 `playfulPop` 弹入翠绿对勾，并在 1.5 秒后自然复原。
- 除非作为页面唯一主 CTA，否则避免整块高饱和实心渐变按钮。

---

## 10. 桌面与移动端能量球 Dock

### 桌面端 Dock

- **折叠能量球**：`48×48px` 正圆；暗色为 `70%` 透黑 + `15%` 亮边 + 青色微光，浅色为 `90%` 白玻璃 + 柔和阴影；桌面端带缓慢呼吸光环；点击弹性展开，拖拽可重定位并持久化至 `localStorage`（距视口边缘至少 `16px`）。
- **展开态**：玻璃胶囊（`24px` 模糊、`12px` 圆角）、`40px` 节奏图标槽、支持光标邻近平滑放大、附带小巧收起把手。

### 移动端底部 Dock

```tsx
<div
  className="fixed bottom-0 left-0 right-0 z-[75] flex items-center px-3 py-2 bg-white/90 dark:bg-black/80 backdrop-blur-xl border-t border-slate-200/60 dark:border-white/10"
  style={{ paddingBottom: "max(8px, env(safe-area-inset-bottom))" }}
>
```

- 能量球 `44×44px`，点击拉起轻模糊遮罩并向上绽放圆角 `16px` 菜单项（配 `40px` 图标井）。
- 支持子菜单推进与清晰返回按钮，兼容设备可附带 `5–10ms` 轻量震动反馈。

---

## 11. 管理端侧边栏与双端数据行

### 侧边栏

- 桌面常驻 `256px` 宽、全高半透明能量带（`backdrop-blur-xl`）。
- 激活项使用共享布局 `12px` 玻璃胶囊：微光幽灵边框 + 顶部高光线 + 左侧能量竖条 + 柔和径向辉光。
- 桌面端允许 `2–3px` 微磁吸悬停；移动端转为菜单按钮 + 抽屉，导航后立即关闭。

### 数据列表（桌面表格 / 移动卡片）

```tsx
{/* 桌面行 */}
<div className="hidden sm:grid grid-cols-[auto_auto_1fr_auto_auto_auto] gap-4 items-center px-5 py-3 transition-colors hover:bg-[var(--color-glass-hover)]">...</div>

{/* 移动端卡片行：核心编辑/删除操作常显 */}
<div className="sm:hidden flex items-center gap-3 p-3">...</div>
```

复选框 `20×20px`，分类图标井 `32×32px`，选中态使用低透明主色底，批量操作栏仅在有选中项时灵动滑入。

---

## 12. 弹窗、输入框与骨架屏

### 弹窗（短视口友好）

```tsx
<AnimatePresence>
  {open && (
    <>
      <motion.div className="fixed inset-0 z-[99] bg-black/50 backdrop-blur-sm" />
      <motion.section
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.98, y: 4 }}
        transition={{ type: "spring", damping: 25, stiffness: 300 }}
        className="fixed z-[100] inset-0 m-auto w-full max-w-lg h-[min(85vh,720px)] flex flex-col overflow-hidden rounded-2xl border shadow-2xl bg-[var(--color-bg-secondary)] border-[var(--color-glass-border)]"
      >
        <header className="shrink-0 flex items-center justify-between px-6 py-4 border-b border-[var(--color-border)]">...</header>
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-5">...</div>
        <footer className="shrink-0 px-6 py-4 border-t border-[var(--color-border)]">...</footer>
      </motion.section>
    </>
  )}
</AnimatePresence>
```

### 输入框

```tsx
<input className="w-full rounded-xl px-4 py-3 bg-[var(--color-glass)] border border-[var(--color-glass-border)] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] transition focus:border-[var(--color-primary)] focus:ring-4 focus:ring-[var(--color-glow)]" />
```

### 结构骨架屏

骨架几何严格对齐真实卡片（同圆角、同内边距、`32/40px` 图标占位、`75%` 标题条、`50%` 描述条），使用主题感知柔光脉动，避免页面加载完毕后产生跳动。
