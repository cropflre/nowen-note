# 弄文轻阅（Nowen Document Viewer）架构说明（v1.7.0 全功能版）

## 1. 进程与安全边界

```mermaid
flowchart LR
  OS["OS Open / argv / Native Dialog / Trusted Drop"] --> Main["Electron Main: fileAssoc.js + externalDocument.js"]
  Main --> Recovery["Isolated Recovery Store (userData/nowen-document-recovery, 0700/0600)"]
  Main --> Prefs["Local Prefs & Positions (userData/document-viewer-*.json)"]
  Main <-->|"Session-bound IPC (sender + mainFrame + exact URL)"| Preload["document-preload.js (sandbox + contextIsolation + webUtils.getPathForFile)"]
  Preload <--> Renderer["document.html (partition: nowen-external-documents, network blocked)"]
  Main -.->|"Explicit user click ONLY"| MainApp["Main Library Window (file:import + requestId idempotency)"]
```

- **路径入口控制**：文件路径仅允许来自 OS `open-file`、`second-instance`/启动 `argv`、主进程原生 `dialog.showOpenDialog` 或 `document-preload.js` 内部 `event.isTrusted === true` 的拖放事件（通过 Electron `webUtils.getPathForFile`）。Renderer 无法向主进程传递任意文件路径。
- **分区与网络隔离**：文档窗口运行在独立 `partition: "nowen-external-documents"`，`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`，拒绝权限请求并通过 `webRequest.onBeforeRequest` 拦截所有外部 `http(s)/ws(s)` 请求。
- **Markdown 图片策略**：相对本地图片走 `document:read-relative-image`（强制限制在文档同级及子目录内、拒绝符号链接与穿越、转 `blob:` URL 并在卸载时释放）；远程图片默认拦截，用户主动开启后走主进程 SSRF 校验（禁止私有/回环/链路本地 IP、禁用重定向、限制 MIME 与 10 MiB）代理返回。

## 2. 核心模块职责

| 模块 | 职责 |
| --- | --- |
| `electron/externalDocument.js` | 输入路径/URI 严格规范化、魔数与 OLE 检测、只读/硬链接识别、异步原子写入（`wx` + `fsync` + `fchmod` + 二次身份复检 + POSIX 目录 `fsync`）、无覆盖副本写、外部差异读取与会话内相对图读取 |
| `electron/documentRecovery.js` | 独立于 SQLite/Outbox 的原子恢复草稿存储；支持文本全文与 Office 最小增量补丁（`officePatches` ≤ 2 MiB），按 `revision` 防旧 ACK 误删，到期自动清理且不触碰原件 |
| `electron/documentPreferences.js` | 独立于账号同步的本地偏好、按不透明 `documentKey` 存储的阅读位置、默认关闭的本地最近文件名与跨平台关联摘要 |
| `electron/fileAssoc.js` | 独立文档窗口生命周期、同名目录区分、去抖 `fs.watch` + `focus` 复检、3 选项关闭与更新前拦截（`closeAllAsync`）、渲染进程崩溃自动重开保草稿、显式导入 `requestId` 幂等与同内容重复检测 |
| `frontend/src/lib/documentAdapter.ts` | 统一能力矩阵 `capabilitiesFor`、代际取消守卫 `createGenerationGuard`、Markdown 白名单净化渲染与目录提取、轻量按行对比 |
| `frontend/src/lib/localOffice.ts` | 安全 ZIP 边界（条目/单条/累计/压缩比 > 100:1 / 嵌套 ZIP / 超时 / 宏检测）、复用 `office/parsers/styles.ts` 与 `numbering.ts`、DOCX/XLSX/PPTX 保真渲染、全文搜索、最小恢复补丁与无损 OPC 另存 |
| `frontend/src/lib/documentEditor.ts` | 文本/Markdown 版本化保存状态机（`clean/dirty/saving/conflict/read-only/error/recoverable`）、外部冲突对比与重载、分屏预览、目录、打印、快捷键与五语切换 |
| `frontend/src/lib/binaryDocument.ts` | Office/PDF 统一阅读壳层、侧栏（目录/缩略图/工作表）、XLSX 公式栏、PPTX 演讲者备注与全屏放映、PDF 连续/单页/旋转/文字层/密码重试/全文搜索与 LRU 显存回收 |

| `electron/legacyOfficeConverter.js` | 自选本机 LibreOffice 检测与隔离沙箱转换（默认关闭，`-env:UserInstallation` 独立配置 + 30s 超时 + 窗口关闭清理临时目录，不自带二进制、不联网） |
| `frontend/src/lib/extendedDocuments.ts` | 扩展本地只读格式纯本地解析器：`CSV/TSV`、`JSON`、`YAML`、`LOG`、`HTML/HTM`（DOMPurify 严格沙箱）、`RTF`、`EPUB`（ZIP 炸弹/穿越/DOCTYPE 守卫） |
| `frontend/src/lib/extendedDocumentViewer.ts` | 扩展本地格式按需懒加载查看器（共享 NOWEN UI 壳层、独立 chunk 不增主包体积） |
| `frontend/src/lib/documentAssist.ts` | 跨格式共用的富导入弹窗、阅读摘录悬浮胶囊、最近本地文档弹窗与用户显式授权文档 AI 抽屉（`<UNTRUSTED_DOCUMENT_DATA>` 防 Prompt Injection 封装） |

## 3. 安全与隐私不变量（全功能已内置于 v1.7.0）

1. **富导入与阅读摘录隔离**：
   - 主进程仅响应用户显式点击发起的 `document:library-context` 与 `document:import`，跨账号/退出登录通过 `librarySession` + `isSameLocalFileScope` 双重拦截。
   - 摘录与导入元数据仅保留源文件名 basename 与页/表/章/行定位，绝不向笔记或远端传输本地绝对路径。
2. **本地最近文档隐私隔离**：
   - `document-recent-files.json` 与渲染层/设置页列表仅存 `{ documentKey, fileName, kind, openedAt, available }`；本机路径映射隔离保存在 `0600` 权限的 `document-recent-paths.local.json` 中，仅由主进程解析与存活检查。
3. **文档 AI 显式授权与防 Prompt Injection**：
   - 零默认后台扫描；发送上限严格截断为 24,000 字符；主窗口仅下发脱敏 `{ configured, provider, model }` 而绝不下发 `ai_api_key`。
   - 文档内容统一经 `buildHardenedDocAiPayload` 转义闭合标签并包裹在 `<UNTRUSTED_DOCUMENT_DATA>` 数据块内，通过主窗口现有 `/ai/chat` 通道发起并支持 `AbortController` 真实中止。
4. **旧版 Office 自选本机转换边界**：
   - `legacyLibreOfficeConvertEnabled` 默认 `false`；即便开启也须用户每次打开时点击确认弹窗；转换结果标记为 `convertedFromLegacy: true` 强制只读展示，原文件零修改，窗口关闭立即 `fs.rmSync` 清理隔离临时目录。
