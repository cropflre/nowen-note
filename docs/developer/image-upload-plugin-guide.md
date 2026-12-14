# 图片上传处理器（外部图床插件）开发指南

Nowen Note 原生内置「本地 / S3 / R2 / MinIO」附件存储，同时向自部署用户与社区开发者开放 **图片上传处理器扩展钩子（`contributes.imageUploadHandlers`）**。

通过该钩子，你可以（或借助 AI）快速编写一个 `.nowen-plugin` 插件，接入 PastePic、Lsky Pro、PicGo Server、Cloudflare Images、自建对象存储网关或任意自定义 HTTP/HTTPS 图床，并在 **设置 → 插件 → 图片上传处理器** 中一键切换。切换后，Web、桌面端与移动端在富文本和 Markdown 编辑器中粘贴、拖拽、选择图片时都会自动走该插件。

---

## 1. 工作原理与二进制上传机制

为了在不突破沙箱 IPC 内存限制（256 KB）的前提下支持大图上传（最高 50 MB）：

1. 编辑器将图片上传到 Nowen 服务端：`POST /api/plugins/:id/image-upload-handlers/:handlerId/run`。
2. 宿主机先完成权限校验（笔记写权限、拒绝锁定/加密/密码保护笔记、MIME 与文件大小校验），随后将图片字节暂存在仅属于当前 `(pluginId, userId)` 的一次性内存暂存区中，生成临时句柄 `uploadHandle`。
3. 宿主机调用插件声明的 `action`，传入以下标准 `input` 字段：
   - `uploadHandle` (`string`): 本次上传的一次性二进制句柄，执行结束后自动销毁。
   - `filename` (`string`): 清理后的文件名。
   - `mimeType` (`string`): MIME 类型（如 `image/png`）。
   - `size` (`number`): 字节大小。
   - `sha256` (`string`): 文件内容 SHA-256 十六进制摘要（可用于去重、签名或命名）。
   - `noteId` (`string`): 关联笔记 ID（可能为空）。
   - `source` (`string`): 上传来源（`editor` / `markdown` / `paste` / `drag-drop` / `upload`）。
   - `settings` (`Record<string, unknown>`): 当前用户在插件设置页保存的非敏感设置值。
4. 插件在沙箱内调用 `nowen.external.fetch(...)`，通过以下两种方式之一让宿主机直接发送原始二进制：
   - **表单上传（`multipart/form-data`）**：传入 `multipartFile: { handle: input.uploadHandle, fieldName, filename, contentType, extraFields }`。
   - **原始二进制直传（如 `PUT` 到预签名 URL / S3 / WebDAV）**：传入 `binaryBodyHandle: input.uploadHandle`。
5. 插件解析图床响应，返回 `{ url, alt?, filename?, message? }`。宿主机校验 URL 为合法 `http://` 或 `https://` 后返回给编辑器插入正文。

---

## 2. Manifest 声明规范（API V2）

### 2.1 `contributes.imageUploadHandlers`

```json
{
  "contributes": {
    "imageUploadHandlers": [
      {
        "id": "upload-image",
        "label": "自定义 HTTP 图床",
        "description": "将编辑器图片上传到自建图床或第三方 API",
        "action": "upload-image",
        "acceptMimeTypes": ["image/*"],
        "maxFileBytes": 20971520
      }
    ]
  }
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 处理器 ID，正则 `/^[a-z][a-z0-9-]{0,63}$/`，插件内唯一 |
| `label` | 是 | 设置下拉框展示名称（1~80 字符） |
| `description` | 否 | 简短描述（最多 300 字符） |
| `action` | 是 | 对应的同步 `actions[].id`（不能为 `background`） |
| `acceptMimeTypes` | 否 | 允许的 MIME 列表，默认 `["image/*"]` |
| `maxFileBytes` | 否 | 单张图片字节上限，默认 20 MB，最大 50 MB |

> 提示：如果对应的 `action.input` 留空 `{}`，宿主机将自动传入完整标准字段（`uploadHandle`、`filename`、`mimeType`、`size`、`sha256`、`noteId`、`source`、`settings`），DIY 编写最省心。

### 2.2 自部署网络权限配置（`permissionConfig`）

自部署图床常见两种部署形态：

1. **固定域名/局域网地址**（推荐）：
   ```json
   "permissions": ["external:fetch", "secrets:use"],
   "permissionConfig": {
     "externalFetchHosts": ["192.168.1.10:36677", "img.example.com"],
     "allowLocalHttp": true
   }
   ```
2. **通用可配置图床插件**（允许用户在插件设置页填写任意 URL，包含局域网 HTTP 与公网 HTTPS）：
   ```json
   "permissions": ["external:fetch", "secrets:use"],
   "permissionConfig": {
     "allowAnyHost": true,
     "allowLocalHttp": true
   }
   ```

- `allowLocalHttp: true`：允许访问白名单（或 `allowAnyHost`）内的 `http://` 与局域网/本机 IP 地址；未声明时默认仅允许公网 `https://`。
- `allowAnyHost: true`：允许访问用户在插件设置里填写的任意主机和端口；安装和授权页面会向管理员明确展示高权限提示。
- `connections` + `secrets:use`：用于安全保存 API Token / Key，宿主机在发起请求时按 `connection` ID 自动注入 `Authorization: Bearer ...`、自定义 Header（如 `X-API-Key`）或 `Basic` 认证，沙箱内不接触明文密钥。

---

## 3. 开箱即用的 DIY 模板（可直接交给 AI 修改）

新建目录 `my-image-host/`，包含以下两个文件，打包成 ZIP 并改后缀名为 `.nowen-plugin`（确保 `manifest.json` 和 `index.js` 在压缩包根目录）即可在 **设置 → 插件 → 安装插件** 上传安装。

### `manifest.json`

```json
{
  "id": "diy.custom-image-host",
  "name": "自定义图床上传器",
  "description": "将编辑器图片上传到 PastePic、Lsky Pro 或任意自定义 HTTP 图床",
  "version": "1.0.0",
  "apiVersion": 2,
  "publisher": "diy",
  "engines": { "nowen": ">=1.6.0 <2.0.0" },
  "categories": ["media"],
  "repository": "https://github.com/your-name/nowen-custom-image-host",
  "license": "MIT",
  "runtime": "sandbox-js",
  "main": "index.js",
  "permissions": ["external:fetch", "secrets:use"],
  "permissionConfig": {
    "allowAnyHost": true,
    "allowLocalHttp": true
  },
  "connections": [
    {
      "id": "api-token",
      "name": "图床 API Token（可选）",
      "type": "bearer",
      "description": "自动作为 Authorization: Bearer <token> 发送"
    }
  ],
  "actions": [
    {
      "id": "upload-image",
      "name": "上传图片到自定义图床",
      "input": {}
    }
  ],
  "contributes": {
    "settings": [
      {
        "key": "endpoint",
        "title": "上传接口 URL",
        "type": "string",
        "description": "例如 https://img.example.com/api/v1/upload 或 http://192.168.1.10:8080/upload"
      },
      {
        "key": "fieldName",
        "title": "文件表单字段名",
        "type": "string",
        "default": "file",
        "description": "常见为 file、image 或 smfile"
      },
      {
        "key": "urlJsonPath",
        "title": "返回 JSON 中的图片 URL 路径",
        "type": "string",
        "default": "data.links.url",
        "description": "支持点号路径，例如 data.url、data.links.url、url"
      },
      {
        "key": "useAuthConnection",
        "title": "携带 API Token 连接凭证",
        "type": "boolean",
        "default": false
      }
    ],
    "imageUploadHandlers": [
      {
        "id": "default",
        "label": "自定义图床",
        "description": "按插件设置中的接口地址上传图片",
        "action": "upload-image",
        "acceptMimeTypes": ["image/*"],
        "maxFileBytes": 20971520
      }
    ]
  }
}
```

### `index.js`

```js
function readPath(obj, dotPath) {
  if (!obj || typeof obj !== "object") return undefined;
  return String(dotPath || "")
    .split(".")
    .filter(Boolean)
    .reduce((acc, key) => (acc && typeof acc === "object" ? acc[key] : undefined), obj);
}

globalThis.__nowenPluginModule = {
  actions: {
    async "upload-image"({ input, nowen }) {
      const settings = input.settings || {};
      const endpoint = String(settings.endpoint || "").trim();
      if (!endpoint) {
        throw new Error("请先在插件设置中填写上传接口 URL (endpoint)");
      }

      const fieldName = String(settings.fieldName || "file").trim() || "file";
      const fetchArgs = {
        url: endpoint,
        method: "POST",
        headers: { Accept: "application/json" },
        multipartFile: {
          handle: input.uploadHandle,
          fieldName,
          filename: input.filename,
          contentType: input.mimeType,
        },
      };
      if (settings.useAuthConnection) {
        fetchArgs.connection = "api-token";
      }

      const response = await nowen.external.fetch(fetchArgs);
      if (!response.ok) {
        throw new Error(`图床返回错误状态码 HTTP ${response.status}`);
      }

      let payload;
      try {
        payload = JSON.parse(response.body);
      } catch {
        // 如果图床直接返回纯文本 URL
        const textUrl = String(response.body || "").trim();
        if (/^https?:\/\//i.test(textUrl)) {
          return { url: textUrl, filename: input.filename };
        }
        throw new Error("图床返回的不是有效 JSON 或图片 URL");
      }

      const configuredPath = String(settings.urlJsonPath || "").trim();
      const url =
        (configuredPath ? readPath(payload, configuredPath) : undefined) ||
        readPath(payload, "data.links.url") ||
        readPath(payload, "data.url") ||
        readPath(payload, "url");

      if (typeof url !== "string" || !url.trim()) {
        throw new Error("未能从图床响应中解析到图片 URL，请检查 urlJsonPath 设置");
      }

      return {
        url: url.trim(),
        filename: input.filename,
      };
    },
  },
};
```

### 打包为 `.nowen-plugin`

```bash
cd my-image-host
zip -r ../diy-custom-image-host.nowen-plugin manifest.json index.js
```

---

## 4. 安全边界与注意事项

- **受保护笔记隔离**：锁定笔记、端到端加密笔记以及受笔记本/文件夹密码保护的笔记**不会**触发外部图床插件上传，避免私密内容离开用户可控存储。
- **失败不静默回落**：当用户激活了外部图床插件后，若网络离线或图床接口报错，编辑器会直接提示错误，而不会悄悄把图片写入 Nowen 本地附件。
- **不落盘执行日志**：图片上传处理器执行时强制 `persistLogs: false`，且单次暂存句柄在执行结束后立即销毁，不能被重复读取或跨用户/跨插件访问。
- **URL 校验**：插件返回值必须是合法的 `http://` 或 `https://` URL，自动拦截 `javascript:`、`data:` 等不安全协议。
