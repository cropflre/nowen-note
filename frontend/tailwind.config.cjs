/** @type {import('tailwindcss').Config} */
/**
 * 将十六进制 CSS 变量映射为支持 Tailwind `/opacity` 修饰符的颜色函数：
 * - 无透明度修饰符（如 `bg-app-surface`）时保持原样输出 `var(--color-surface)`，
 *   确保不支持 `color-mix()` 的旧版 WebView 零退化；
 * - 带透明度修饰符（如 `bg-app-surface/95`、`border-app-border/80`）时输出
 *   `color-mix(in srgb, var(--color-surface) 95%, transparent)`，兼容所有浅色/深色与自定义皮肤。
 */
function varColor(variable) {
  return ({ opacityValue }) => {
    if (opacityValue === undefined || String(opacityValue).startsWith("var(")) {
      return `var(${variable})`;
    }
    const num = Number(opacityValue);
    if (Number.isFinite(num)) {
      const pct = Math.round(num * 10000) / 100;
      return `color-mix(in srgb, var(${variable}) ${pct}%, transparent)`;
    }
    return `var(${variable})`;
  };
}

/** Solid (or nearly solid) fills carry white text; light tints keep the accent itself. */
function fillColor(accent, fill) {
  return ({ opacityValue }) =>
    varColor(opacityValue !== undefined && Number(opacityValue) < 0.5 ? accent : fill)({ opacityValue });
}

/**
 * 组件里写死的灰色和状态色文字也按主题取值：原色阶写在浅色底上只有 2.4–4.4:1，深色底上的 zinc-500 只有 3.7:1。
 * 只换文字，同名的背景和边框不变；取值在 src/index.css，由 appAppearanceContrast.test.ts 逐个外观核对。
 */
function readableText(hue, ...shades) {
  return Object.fromEntries(shades.map((shade) => [shade, varColor(`--text-${hue}-${shade}`)]));
}

module.exports = {
  darkMode: "class",
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      opacity: {
        6: "0.06",
        8: "0.08",
        12: "0.12",
        14: "0.14",
        16: "0.16",
        18: "0.18",
        22: "0.22",
        24: "0.24",
        72: "0.72",
        76: "0.76",
        78: "0.78",
        82: "0.82",
        84: "0.84",
        88: "0.88",
        92: "0.92",
        96: "0.96",
        98: "0.98",
      },
      colors: {
        // 语义化颜色 - 通过 CSS 变量切换 Light/Dark，同时支持 /opacity 透明度修饰符
        app: {
          bg: varColor("--color-bg"),
          surface: varColor("--color-surface"),
          sidebar: varColor("--color-sidebar"),
          elevated: varColor("--color-elevated"),
          border: varColor("--color-border"),
          hover: varColor("--color-hover"),
          active: varColor("--color-active"),
        },
        tx: {
          primary: varColor("--color-text-primary"),
          secondary: varColor("--color-text-secondary"),
          tertiary: varColor("--color-text-tertiary"),
          // 第四级文字色：禁用态 / 极弱提示（HIG quaternaryLabelColor 对齐）。
          // 默认皮肤也有回退定义，保证所有皮肤下都能用 text-tx-quaternary。
          quaternary: varColor("--color-text-quaternary"),
          inverse: varColor("--color-text-inverse"),
        },
        // NOTE: "accent" 原本是 DEFAULT 对象，扩展后同时支持 bg-accent / bg-accent-primary 等
        accent: {
          DEFAULT: varColor("--color-hover"), // shadcn 风格的 bg-accent（悬停态浅灰）
          foreground: varColor("--color-text-primary"),
          primary: varColor("--color-accent-primary"),
          secondary: varColor("--color-accent-secondary"),
          warning: varColor("--color-accent-warning"),
          danger: varColor("--color-accent-danger"),
          muted: varColor("--color-accent-muted"),
        },
        // shadcn 语义色别名，映射到已有 CSS 变量。
        // 之所以加这些：项目里有大量组件（WorkspaceSwitcher、MembersPanel、TagInput、
        // SlashCommands 等）直接使用 bg-popover / bg-card / bg-background / border-border
        // / text-muted-foreground 等 shadcn 习惯类。若不定义，它们会变成透明色，
        // 导致下拉/浮层背景穿透，出现视觉错位。
        background: varColor("--color-bg"),
        foreground: varColor("--color-text-primary"),
        card: {
          DEFAULT: varColor("--color-elevated"),
          foreground: varColor("--color-text-primary"),
        },
        popover: {
          DEFAULT: varColor("--color-elevated"),
          foreground: varColor("--color-text-primary"),
        },
        primary: {
          DEFAULT: varColor("--color-accent-primary"),
          foreground: varColor("--color-text-inverse"),
        },
        secondary: {
          DEFAULT: varColor("--color-surface"),
          foreground: varColor("--color-text-primary"),
        },
        muted: {
          DEFAULT: varColor("--color-surface"),
          foreground: varColor("--color-text-secondary"),
        },
        destructive: {
          DEFAULT: varColor("--color-accent-danger"),
          foreground: varColor("--color-text-inverse"),
        },
        border: varColor("--color-border"),
        input: varColor("--color-border"),
        ring: varColor("--color-accent-primary"),
      },
      textColor: {
        zinc: readableText("zinc", 400, 500, 600),
        red: readableText("red", 500, 600),
        rose: readableText("rose", 500, 600),
        ...Object.fromEntries(
          ["sky", "amber", "emerald", "teal", "cyan", "orange", "green", "fuchsia", "pink", "blue", "violet", "purple", "indigo"]
            .map((hue) => [hue, readableText(hue, 600)]),
        ),
      },
      backgroundColor: {
        accent: {
          primary: fillColor("--color-accent-primary", "--color-accent-fill"),
          danger: fillColor("--color-accent-danger", "--color-accent-danger-fill"),
        },
      },
      fontFamily: {
        sans: ['Inter', 'PingFang SC', 'Microsoft YaHei', 'Hiragino Sans GB', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['JetBrains Mono', 'Fira Code', 'monospace'],
      },
      borderRadius: {
        // 与 CSS 变量绑定的语义圆角令牌：
        //   rounded-window → 窗口/大面板（macOS 10px，默认 10px）
        //   rounded-card   → 卡片/列表项（macOS 8px）
        //   rounded-button → 按钮（macOS 6px）
        //   rounded-input  → 输入框（macOS 5px）
        // 皮肤切换时值由 index.css 里的 --radius-* 覆盖，组件代码无需改。
        window: "var(--radius-window)",
        card: "var(--radius-card)",
        button: "var(--radius-button)",
        input: "var(--radius-input)",
      },
      // Motion Design System：取值来自 src/motion.css 的 CSS 变量（JS 侧镜像在 src/lib/motion.ts）。
      // tailwindcss-animate 会把 duration-* / ease-* 同步到 animation-duration / timing-function。
      transitionDuration: {
        instant: "var(--motion-duration-instant)",
        fast: "var(--motion-duration-fast)",
        normal: "var(--motion-duration-normal)",
        slow: "var(--motion-duration-slow)",
      },
      transitionTimingFunction: {
        standard: "var(--motion-ease-standard)",
        enter: "var(--motion-ease-enter)",
        exit: "var(--motion-ease-exit)",
      },
      transitionProperty: {
        // 交互反馈只过渡颜色、透明度、阴影与 transform，不触发布局。
        interactive: "color, background-color, border-color, text-decoration-color, fill, stroke, opacity, box-shadow, transform",
      },
      boxShadow: {
        popover: "var(--shadow-popover)",
        dialog: "var(--shadow-dialog)",
      },
      animation: {
        "fade-in": "fadeIn 0.2s ease-out",
        "slide-in": "slideIn 0.3s ease-out",
        "nowen-fade-in": "nowen-fade-in var(--motion-duration-normal) var(--motion-ease-standard)",
        // backwards：配合 animation-delay 做错峰时，等待期间保持起始帧，结束后不残留样式。
        "nowen-rise-in": "nowen-rise-in var(--motion-duration-normal) var(--motion-ease-enter) backwards",
        "nowen-tree-reveal": "nowen-tree-reveal var(--motion-duration-fast) var(--motion-ease-enter)",
      },
      keyframes: {
        fadeIn: {
          "0%": { opacity: "0" },
          "100%": { opacity: "1" },
        },
        slideIn: {
          "0%": { transform: "translateX(-10px)", opacity: "0" },
          "100%": { transform: "translateX(0)", opacity: "1" },
        },
        "nowen-fade-in": {
          from: { opacity: "0" },
          to: { opacity: "1" },
        },
        "nowen-rise-in": {
          from: { opacity: "0", transform: "translateY(4px)" },
          to: { opacity: "1", transform: "none" },
        },
        "nowen-tree-reveal": {
          from: { opacity: "0", transform: "translateY(-3px)" },
          to: { opacity: "1", transform: "none" },
        },
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
};
