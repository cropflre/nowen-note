# Attachment Upload Contract

> Issue #780：修复媒体上传大小限制前后端不一致，以及“附件上传完成”被误当成“正文插入成功”的问题。

## 目标

附件上传必须有两个清晰、可复用的产品契约：

1. **Attachment Upload Policy**：服务端是文件大小上限的唯一权威来源，前端不得维护另一套业务上限。
2. **Media Commit Lifecycle**：附件写入存储只是中间态，只有对应附件标记已经进入编辑器正文后，UI 才能显示最终成功。

## 1. Attachment Upload Policy

后端实际限制仍由：

```text
MAX_ATTACHMENT_SIZE_MB
```

控制，默认 `100 MiB`，最大可配置 `10240 MiB`。

`index.hardened.ts` 会加载：

```text
backend/src/runtime/attachment-upload-policy.ts
```

该 runtime 在 `/api/attachments` 挂载前注册：

```text
GET /api/attachment-upload-policy
```

响应示例：

```json
{
  "maxAttachmentSizeBytes": 524288000,
  "maxAttachmentSizeMiB": 500
}
```

前端通过 `attachmentUploadPolicy.ts` 读取并缓存该值，因此部署者从 `100` 调整到 `500` 后不需要重新编译前端。

### 失败降级

如果策略接口因为旧服务端、网络或认证状态暂时不可用，前端会保留 `100 MiB` 作为展示 fallback，但它**不是权威拒绝条件**。

原因：服务器可能已经配置为 `500 MiB`。策略获取失败时本地直接按 `100 MiB` 拒绝，会再次制造前后端能力不一致。

这种场景最终仍由真正的附件 POST 决定是否允许上传。

## 2. 统一上传边界

`attachmentUploadPolicyBridge.ts` 在应用启动时包装 `api.attachments.upload`。

因此以下入口自动共享同一限制：

- 富文本编辑器
- Markdown 编辑器
- 拖拽
- 粘贴
- 移动端媒体选择面板
- 其它复用 `api.attachments.upload` 的导入/附件流程

业务组件不应再自行写：

```ts
if (file.size > 100 * 1024 * 1024) ...
```

或：

```ts
if (file.size > 1024 * 1024 * 1024) ...
```

作为产品级上传上限。

## 3. 413 Contract

历史 `attachments-core` 仍负责真正的 `File.size` 服务端强制校验。

runtime 会把历史 413 响应标准化成：

```json
{
  "code": "ATTACHMENT_TOO_LARGE",
  "maxSizeBytes": 104857600,
  "actualSizeBytes": 104857601,
  "error": "文件大小超过服务器允许的 100 MiB"
}
```

canonical `/api/attachments` multipart 请求会附加：

```text
__uploadSize=<File.size>
```

作为错误元数据提示。该值**不参与服务端授权或大小判定**；真正的限制仍由后端收到的 `File.size` 决定，不能信任客户端 hint 绕过限制。该 query 仅用于标准附件上传，不会扩散到 task attachments 或其它 multipart API。

`UploadRequestError` 会保留：

```text
code = ATTACHMENT_TOO_LARGE
status = 413
maxSizeBytes
actualSizeBytes
retryable = false
```

所以 UI 和未来其它客户端可以使用结构化信息，而不是解析中文错误字符串。

## 4. Media Commit Lifecycle

旧链路：

```text
uploadMediaAttachment
    ↓
附件 POST 成功
    ↓
emit success   ← 过早
    ↓
Tiptap / Markdown 尝试插入节点
```

这会把两个不同完成状态混为一谈。

新链路：

```text
start
  ↓
附件 POST
  ↓
返回 MediaUploadResult
  ↓
调用方沿用现有编辑器插入流程
  ↓
mediaInsertionCommit 等待当前笔记的正文保存确认
  ├─ 服务端确认且正文包含该视频 → success
  ├─ 离线队列接收且正文包含该视频 → 已插入，待同步
  └─ 30 秒未确认 → error（附件仍保留在附件库）
```

### 为什么不重写两个编辑器

Tiptap 和 Markdown 已经有各自稳定的插入逻辑。#780 不应该为了统一状态而复制第三套插入实现。

`mediaInsertionCommit.ts` 只在当前笔记的保存结果或离线队列正文中确认该视频，不再扫描全页面 DOM：

- Tiptap：匹配带该 attachment id 的持久化 `video` 节点；
- Markdown：匹配持久化正文中的 `@[video](附件 URL)`；
- 同时兼容带短期签名参数的运行时附件 URL。

未确认插入时生命周期返回：

```text
视频已上传，但正文插入或保存确认失败。点击“重试失败项”会复用已上传文件重新插入，也可从附件库手动插入。
```

此时 `mediaUploadService` 会在当前页面会话中暂存该 `MediaUploadResult`。用户点击现有“重试失败项”后，编辑器重新执行插入流程，但**不会再次 POST 同一个视频**；确认当前笔记正文保存后才清除暂存并进入最终 success。离线队列接收只能显示“待同步”，不能显示服务端保存成功。

这样同时解决两个问题：

```text
假成功 → 不再发生
插入失败后反复重试 → 不再制造重复附件/更多孤儿文件
```

如果页面已经离开，内存恢复缓存自然释放；附件本体仍保留在附件库，用户仍可以手动重新插入。

## 5. 大文件 timeout

本能力不会回退 #768 已建立的动态上传 deadline。

文件大小限制解决的是：

```text
Can upload?
```

timeout 解决的是：

```text
How long should this valid upload be allowed to run?
```

两者是独立能力。

几百 MiB / GiB 级文件未来如果需要更高可靠性，应单独设计分片上传与断点续传，不应继续无限提高单请求 timeout。

## 6. 回归边界

至少覆盖：

```text
99 MiB
100 MiB
100 MiB + 1 byte
MAX_ATTACHMENT_SIZE_MB=500
structured 413
runtime upload-size hint
upload-size hint only for /api/attachments
Tiptap / Markdown 当前笔记正文保存确认
别的笔记或仅 DOM 中出现 marker 不算成功
离线保存排队只显示待同步
uploaded-but-not-inserted
retry insertion without duplicate upload
large-file dynamic timeout
```

发版前还需在 Web、Windows、Android、iOS 上分别用工具栏、粘贴、拖拽或系统媒体选择器走一遍：上传小于限制的视频，确认保存后刷新仍可播放；超限文件在上传前被阻止；上传成功但正文未保存时不出现成功提示；离线排队仅显示“待同步”。自动化测试不能替代这些设备验收。

## 7. 后续演进

当真实需求出现时，可以继续演进：

```text
Attachment Upload Policy
        ↓
Upload Session
        ↓
Chunked Upload
        ↓
Resume / Retry
        ↓
Integrity Check
        ↓
Commit Attachment
```

当前 #780 只建立上传限制契约和媒体 commit lifecycle，不提前设计分片协议或 Public Plugin API。

## 8. 文件管理上传去重与缺失文件修复

`POST /api/files/upload` 仅在同一上传者、同一工作区（或个人空间）内按 SHA-256 去重。命中数据库记录后，必须通过 `checkAttachmentObjectExists` 检查实体文件；数据库记录本身不代表上传已完成。

- 实体存在：返回 `200`、`deduplicated: true`，不重复写入。
- 本地文件不存在或 S3 HEAD 返回 `404`：把本次上传的内容写回原 `path`，保留附件 ID、文件名和笔记引用；成功后更新 MIME、大小、上传来源及目标文件夹，返回 `200`、`deduplicated: true`、`repaired: true`，并记录修复日志。
- 本地访问错误、S3 权限/网络/服务错误或配置不完整：返回 `500` 和 `ATTACHMENT_STORAGE_*` 错误码，不把这些错误当成文件缺失。
- 补写失败：返回失败，保留原附件记录及其元数据，允许用户解决存储问题后重新上传。
- 未命中去重记录：继续新建附件，成功返回 `201`。

文件列表和统计使用相同的附件可见性规则。手动上传附件独立授权，不依赖隐藏占位笔记仍然存在；`myUploads` 也从同一可见集合计算，保证其总数不超过 `total`。

`backend/tests/file-upload-dedup-repair.test.ts` 覆盖本地/S3 缺失补写、原 ID 引用及下载、正常去重、存储错误、上传者/工作区隔离，以及历史占位笔记缺失时的列表/统计一致性。

## 9. Markdown 图片地址与后缀

图片上传响应保留原 `url`，新增 `imageUrl`，例如 `https://notes.example/api/attachments/<id>/image.jpg`。后缀由服务端识别后的附件 MIME 决定；Markdown 工具栏、粘贴和拖拽使用此地址，富文本继续使用原附件引用。地址优先使用文件公开地址、公开 Web 地址，其次使用请求地址。跨站使用需要配置可访问的公网地址，并将 `/api/attachments/*` 和 `/api/f/*` 反向代理到同一服务。

命名地址与原地址共用附件 ID、存储、签名及 ACL，不复制文件，也不在上传时自动创建公开分享。Markdown 保存时保留完整命名地址，移除运行时查询凭据；渲染仍按当前会话换取附件访问权限。常规复制和选区复制包含命名图片的 Markdown 时，通过现有 `file-share` 接口生成带后缀的可撤销外链（`/api/f/<token>.jpg`），用于浏览器直接打开或外部 Markdown 图片引用。外链关闭、无分享权限或网络失败时，复制失败，不降级输出不可用的站内链接。

图床和文件管理复制的公开链接使用同一套地址规则。比如文件公开地址设为 `https://files.example/nowen`，复制 Markdown 文件会得到 `https://files.example/nowen/api/f/<token>`。路径前缀由反向代理转发时去掉。只启用 S3 直链下载时，只有明确请求下载原件并通过权限校验后才会跳转到临时签名地址。同时开启[直链预览](../s3-direct-preview.md)后，符合条件的预览和普通文件外链也会跳转。撤销分享会阻止签发新地址，已签发地址仍可在 60 秒内使用。

旧 `/api/attachments/<id>` 地址继续有效。已有正文不批量改写；新格式需要前后端一起更新。浏览器回归在隔离资料目录中覆盖上传、保存重开、预览、常规复制源码及匿名图片访问；后端回归覆盖去重、外链权限、撤销和原始字节一致性。
