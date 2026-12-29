# `office/` — 自研 Office 文档（Word/Excel/PPT）模块

> 长期自研路线：在 Nowen Note 内原生预览与有限编辑 OOXML 文档（`.docx` / `.xlsx` / `.pptx`），不依赖服务端转换，不引入重型商业 Office 内核。

## 设计原则

1. **IR 与 OPC 分层**：OOXML 解析进入 IR 或安全 DOM 映射，导出/另存副本严格保留未修改的 OPC 部件与关系。
2. **轻量依赖**：ZIP 容器复用项目已有的 `jszip`；XML 解析优先使用原生 `DOMParser`，配合大小上限、压缩比检查与 `<!DOCTYPE`/`<!ENTITY` 拦截。
3. **跨模块复用**：主笔记库 Word/PPT 编辑器与桌面独立阅读器「弄文轻阅」（`frontend/src/lib/localOffice.ts`）共享 `parsers/styles.ts` 与 `parsers/numbering.ts`，避免维护两套不兼容的样式/编号模型。
4. **诚实降级**：不隐瞒复杂排版/宏/动画/公式重算限制，所有未完整渲染的特性通过显式 `warnings` 列表向用户说明。

## 目录结构

```text
office/
├── ir/           # DocxIR / PptDeckIR 内部数据模型
├── opc/          # Open Packaging Convention：zip + parts 关系读取
├── parsers/      # docx-parser.ts / pptx-parser.ts / styles.ts / numbering.ts
├── serializers/  # docx-blank.ts / docx-serializer.ts / pptx-serializer.ts / tiptap-to-ir.ts / ir-to-tiptap.ts
├── word/         # WordViewer.tsx / DocxAttachmentPreview.tsx
├── __tests__/    # wordRoundTrip.test.ts / pptRoundTrip.test.ts
└── index.ts      # 模块公开 API
```

## 当前真实实现状态（v1.7.0）

### Word (`.docx`)
- [x] OPC 读取、样式继承链（`styles.ts`，支持中文“标题 1”与 `basedOn` 链）、多级编号与 Wingdings 符号映射（`numbering.ts`）
- [x] 段落对齐、缩进、行距、字体/颜色/高亮、底纹、分页符、页眉/页脚基础布局
- [x] 表格列宽、横向合并（`gridSpan`）与纵向合并（`vMerge`）、底纹与边框
- [x] 内联与定位图片（`blob:` URL 生命周期托管）、安全超链接
- [x] `DocxIR` ↔ Tiptap JSON 双向转换与 `createDocx` 序列化（见 `wordRoundTrip.test.ts`）
- [x] 桌面「弄文轻阅」复用 `styles.ts` / `numbering.ts` 实现保真预览、目录提取、只修改 `<w:t>` 的无损 OPC 另存副本、最小补丁崩溃恢复与显式降级提示（浮动对象/修订/批注/域代码/SmartArt/宏）

### Excel (`.xlsx`)
- [x] `frontend/src/lib/sheetXlsx.ts` 提供有界流式解压（`boundedPartReader`）、1900/1904 日期、公式缓存、多工作表解析与单表往返
- [x] 桌面「弄文轻阅」（`frontend/src/lib/localOffice.ts`）支持多工作表、空表、日期/货币/百分比格式、合并单元格、行列宽高、基础样式、冻结窗格、公式栏与选区信息、缓存过期提醒与受限单元格另存副本
- [ ] 公式求值引擎（留待后续按需懒加载，当前公式只读不重算）

### PowerPoint (`.pptx`)
- [x] `PptDeckIR` + `parsePptx` / `createPptx` 双向往返与大纲转 PPT（见 `pptRoundTrip.test.ts`）
- [x] 桌面「弄文轻阅」支持 `sldSz` 真实画布宽高比、主题色板、定位文本框与基本形状、图片、表格、缩略图侧栏、演讲者备注只读面板、全屏放映与动效/SmartArt/图表降级提示

## 明确不做 / 边界

- 不解析旧版二进制 `.doc` / `.xls` / `.ppt`（检测到 OLE/CFB 文件头立即拒绝并提示转换）
- 不执行任何 VBA 宏（`vbaProject.bin` 仅提示已禁用）
- 不自动联网加载外部字体、外部关系或远程媒体
- 桌面独立阅读器绝不原地覆写 Office 原件，任何有限编辑仅允许「另存副本」
