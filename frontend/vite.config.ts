import { inlineBootLocales } from "./inlineBootLocales"
import path from "path"
import { sourceUrl } from "./sourceUrl"
import fs from "node:fs"
import { execSync } from "node:child_process"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"

// 读取根 package.json 的 version，注入到前端以便 UI 展示真实版本号
// （release.sh 会在发布时更新根 package.json 的 version 字段）
const rootPkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf-8"),
) as { version?: string }
const APP_VERSION = rootPkg.version || "0.0.0"

function resolveAppCommit(): string {
  const envCommit = (process.env.NOWEN_BUILD_COMMIT || process.env.GITHUB_SHA || "").trim()
  if (envCommit) return envCommit.slice(0, 12)
  try {
    return execSync("git rev-parse --short HEAD", {
      cwd: path.resolve(__dirname, ".."),
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).toString("utf-8").trim().slice(0, 12) || "dev"
  } catch {
    return "dev"
  }
}
const APP_COMMIT = resolveAppCommit()

/**
 * React Flow 用 BigInt 做刷新计数器，Chrome 64–66 和 Safari 13 没有 BigInt，一渲染就报错。
 * 只把这个包里的计数器换成普通数字；不在全局补 BigInt，免得其他库误判运行环境。
 */
function reactFlowWithoutBigInt(): Plugin {
  return {
    name: "nowen:react-flow-without-bigint",
    apply: "build",
    transform(code, id) {
      if (!id.includes("/node_modules/@xyflow/react/") || !code.includes("BigInt(")) return null
      return { code: code.replace(/\bBigInt\(/g, "Number("), map: null }
    },
  }
}

/** Mermaid 引用的 elkjs 改用按需加载的独立脚本，原因见 elkLayoutEngine.ts。 */
function elkAsStandaloneScript(): Plugin {
  return {
    name: "nowen:elk-as-standalone-script",
    apply: "build",
    enforce: "pre",
    resolveId(id) {
      return id === "elkjs/lib/elk.bundled.js" ? path.resolve(__dirname, "./src/lib/elkLayoutEngine.ts") : null
    },
  }
}

/**
 * 把首屏必需依赖与低频导出/Markdown 依赖分开。此前 vendor-lib 同时包含
 * framer-motion 和 JSZip/Turndown，登录页只要使用动画就会把低频工具一起下载。
 */
const VENDOR_CHUNKS: Record<string, string[]> = {
  'vendor-react': ['react', 'react-dom'],
  'vendor-ui': ['framer-motion', 'lucide-react'],
  'vendor-i18n': ['i18next', 'react-i18next'],
  'vendor-archive': ['jszip'],
  'vendor-date': ['date-fns'],
}

/**
 * The aggregate locale JSON files are compatibility/test fixtures only.
 * Detect accidental imports before rendering chunks as tree shaking happens
 * too late to avoid their parse/AST memory costs.
 */
function productionLocaleGraphGuard(): Plugin {
  return {
    name: "nowen:production-locale-graph-guard",
    apply: "build",
    buildEnd(error) {
      if (error) return
      for (const id of this.getModuleIds()) {
        const normalized = id.replace(/\\/g, "/").split("?")[0]
        if (/\/src\/i18n\/testResources\.fixture\.ts$/.test(normalized) ||
            /\/src\/i18n\/locales\/(zh-CN|zh-TW|en|ja|ko)\.json$/.test(normalized)) {
          this.error("Test-only aggregate locale entered production module graph: " + normalized)
        }
      }
    },
  }
}

export default defineConfig(({ mode }) => ({
  // Electron 远端/API-only 模式会直接加载打包后的 frontend/dist/index.html。
  // 使用相对 base，确保 file:// 下 /assets 不会解析到磁盘根目录。
  base: process.env.VITE_NOWEN_CLOUDFLARE === "1" ? "/" : "./",
  root: path.resolve(__dirname),
  plugins: [
    react(),
    reactFlowWithoutBigInt(),
    elkAsStandaloneScript(),
    productionLocaleGraphGuard(),
    { name: "nowen:boot-locales", transformIndexHtml: inlineBootLocales },
  ],
  define: {
    "import.meta.env.NOWEN_SOURCE_URL": JSON.stringify(sourceUrl(path.resolve(__dirname, ".."), process.env)),
    // 编译期常量；使用 JSON.stringify 确保是带引号的字符串字面量
    __APP_VERSION__: JSON.stringify(
      (mode === "harmony" && process.env.NOWEN_HARMONY_VERSION) || APP_VERSION,
    ),
    __APP_COMMIT__: JSON.stringify(APP_COMMIT),
  },
  resolve: {
    alias: [
      ...(mode === "harmony" ? [{
        find: /^@aparajita\/capacitor-secure-storage$/,
        replacement: path.resolve(__dirname, "./src/lib/harmonySecureStorage.ts"),
      }] : []),
      // Issue #512：内容树快捷“+”统一选择富文本、Markdown 或文件夹。
      // Runtime 壳通过相对路径加载原面板，避免精确别名递归。
      {
        find: /^@\/components\/KnowledgeTreePanel$/,
        replacement: path.resolve(__dirname, "./src/components/KnowledgeTreeCreateMenuRuntime.tsx"),
      },
      {
        find: /^@\/components\/AISettingsPanel$/,
        replacement: path.resolve(__dirname, "./src/components/AISettingsReliabilityShell.tsx"),
      },
      // Issue #369：保留原 schema / serializer，仅替换高成本媒体 NodeView、公式与全文搜索壳。
      // Runtime 壳内部使用相对路径导入原组件，避免精确别名递归。
      {
        find: /^@\/components\/VideoExtension$/,
        replacement: path.resolve(__dirname, "./src/components/VideoExtensionRuntime.tsx"),
      },
      {
        find: /^@\/components\/MermaidView$/,
        replacement: path.resolve(__dirname, "./src/components/MermaidViewRuntime.tsx"),
      },
      {
        find: /^@\/components\/MathExtensions$/,
        replacement: path.resolve(__dirname, "./src/components/MathExtensionsRuntime.tsx"),
      },
      {
        find: /^@\/components\/SearchReplacePanel$/,
        replacement: path.resolve(__dirname, "./src/components/SearchReplacePanelRuntime.tsx"),
      },
      // Issue #369：统一监听 Markdown / Tiptap 首次可交互，普通模式超时后自动降级。
      // 初始化壳再通过相对路径进入原运行时，避免精确别名递归。
      {
        find: /^@\/components\/MarkdownEditor$/,
        replacement: path.resolve(__dirname, "./src/components/MarkdownEditorInitializationRuntime.tsx"),
      },
      {
        find: /^@\/components\/TiptapEditor$/,
        replacement: path.resolve(__dirname, "./src/components/TiptapEditorInitializationRuntime.tsx"),
      },
      // Issue #369：Tiptap 派生数据只扫描一次；优化模式暂停实时全文大纲。
      {
        find: /^@\/lib\/proseMirrorPlainText$/,
        replacement: path.resolve(__dirname, "./src/lib/proseMirrorPlainTextRuntime.ts"),
      },
      // 公开分享查看器包含 Markdown 渲染、评论和访客身份逻辑，只在分享路由命中时加载。
      {
        find: /^@\/components\/SharedNoteView$/,
        replacement: path.resolve(__dirname, "./src/components/LazySharedNoteViewRuntime.tsx"),
      },
      // Issue #369 P2：在不侵入 EditorPane 主体的前提下增加事务化文档拆分入口。
      {
        find: /^@\/components\/EditorPane$/,
        replacement: path.resolve(__dirname, "./src/components/EditorPaneRuntime.tsx"),
      },
      // 命令面板包含全文搜索中心；关闭状态只保留轻量壳，首次按 Cmd/Ctrl+K 时再下载。
      {
        find: /^@\/components\/common\/CommandPalette$/,
        replacement: path.resolve(__dirname, "./src/components/common/LazyCommandPaletteRuntime.tsx"),
      },
      // 登录页不应同步下载整个工作台。以下壳只保留轻量 Suspense 边界，
      // 真正的业务模块在用户进入对应页面时再加载。
      {
        find: /^@\/components\/Sidebar$/,
        replacement: path.resolve(__dirname, "./src/components/LazySidebarRuntime.tsx"),
      },
      {
        find: /^@\/components\/NavRail$/,
        replacement: path.resolve(__dirname, "./src/components/LazyNavRailRuntime.tsx"),
      },
      {
        find: /^@\/components\/NoteList$/,
        replacement: path.resolve(__dirname, "./src/components/LazyNoteListRuntime.tsx"),
      },
      {
        find: /^@\/components\/EditorSplitView$/,
        replacement: path.resolve(__dirname, "./src/components/LazyEditorSplitViewRuntime.tsx"),
      },
      {
        find: /^@\/components\/NotebookShareJoinView$/,
        replacement: path.resolve(__dirname, "./src/components/LazyNotebookShareJoinViewRuntime.tsx"),
      },
      { find: "@", replacement: path.resolve(__dirname, "./src") },
    ],
  },
  // 五种语言的文案接近 4 MB。整串交给 JSON.parse，浏览器加载语言包更快，构建时也不用为它们生成语法树。
  json: { stringify: true },
  optimizeDeps: {
    esbuildOptions: {
      keepNames: true,
    },
  },
  // Keep worker output compatible with the Chrome 64 / older Android WebView build target.
  worker: {
    format: "iife",
  },
  build: {
    target: ["chrome64", "safari13"],
    cssTarget: ["chrome64", "safari13"],
    sourcemap: false,
    manifest: true,
    // Safari / WKWebView are first-class web targets. Keep Vite's modulepreload fallback
    // enabled so older WebKit does not stall while resolving lazy startup chunks.
    modulePreload: { polyfill: true },
    // 降低 chunk 大小警告阈值
    chunkSizeWarningLimit: 2000,
    // 打印 gzip 体积那一步正好在内存最高的时候，4 GB 上限下会偶发内存不足；体积由 verify:bundle 单独检查。
    reportCompressedSize: false,
    rollupOptions: {
      input: [path.resolve(__dirname, "index.html"), path.resolve(__dirname, "document.html")],
      output: {
        // 按需加载拆得越细，首屏零碎文件越多，外网访问 NAS 时每个文件都要多等一次往返。
        // 小于约 3.5KB 的块并进相邻的块；再调大会把首屏用不到的代码也并进来，总下载量反而增加。
        experimentalMinChunkSize: 3500,
        manualChunks(id, { getModuleInfo }) {
          // 冷门语言的高亮和断词表各自只有几 KB。不单独留着的话，上面的合并会把首屏的小模块塞进去，它们就跟着一起下载。
          const leaf = /\/node_modules\/@(?:codemirror\/legacy-modes\/mode|univerjs\/engine-render\/lib\/es)\/([\w-]+)\.js$/.exec(id)
          if (leaf && !getModuleInfo(id)?.importedIds.length) return leaf[1]
          const pkg = /^\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(id.slice(Math.max(0, id.lastIndexOf("/node_modules/"))))?.[1]
          return Object.keys(VENDOR_CHUNKS).find((name) => VENDOR_CHUNKS[name].includes(pkg ?? ""))
        },
      },
    },
  },
  server: {
    host: "0.0.0.0",
    allowedHosts: true,
    // 接受来自手机 App（Capacitor WebView）跨 origin 的 HMR WebSocket 握手。
    // 手机侧的 `capacitor.config.ts#server.url` 会把 WebView 直接指向
    // `http://<电脑LAN_IP>:5173`，此时 host 就是 LAN IP。
    // 不设 hmr.host 时 vite 会把 HMR clientScript 固定成某个值（通常是 localhost），
    // 导致手机端无法命中 HMR 通道——因此显式放开。
    proxy: {
      "/api": {
        target: "http://localhost:3001",
        changeOrigin: true,
      },
      // 后端的实时协作 WebSocket（Y.js presence / 协同编辑）也必须代理，
      // 否则手机端 `new WebSocket("/ws")` 会落到 vite 自己的 HMR server 上。
      "/ws": {
        target: "ws://localhost:3001",
        ws: true,
        changeOrigin: true,
      },
    },
  },
}))
