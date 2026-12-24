import { registerAttachmentAccessResponse } from "./attachmentAccess";
import { getToken, request } from "./client";
import { fetch, getBaseUrl, getCurrentWorkspace } from "./connection";

export const attachmentsApi = {
  // ========== Attachments（图片/任意格式附件走文件，不再内联 base64）==========
  //
  // 统一把编辑器里的二进制内容从 data:image;base64,... 迁到 /api/attachments/<id>。
  // 粘贴、拖拽、点"插入图片/插入附件"按钮都应走 uploadAttachment；导入
  // （importService）在解析到本地图片时也走这里把字节落盘。
  //
  // 后端不再限制 MIME（只黑掉极少数高危可执行类型），任何文件都能上传。
  // 响应里多带一个 category: "image" | "file"，前端据此决定编辑器里：
  //   - "image" → 插 <img>
  //   - "file"  → 插「附件链接」（<a download="原文件名">📎 文件名 (大小)</a>）
  //
  // 返回的 url 是用于持久化的相对裸链；accessUrls 是仅供当前会话展示的短期签名。
  // 前端先注册 accessUrls，再由渲染桥替换真实网络请求，避免把过期签名写进笔记。
  attachments: {
    /**
     * 上传一份附件（任意格式）。
     *
     * @param noteId 必须：绑定的笔记 ID，后端用它做 ACL 校验
     * @param file   File 对象（粘贴得到的 File、拖拽文件、或 input.files[0]）
     * @returns      { id, url, mimeType, size, filename, category }
     *
     * 注意：
     *   - 本调用绕过 request() 通用封装，因为 Content-Type 需要让浏览器自动
     *     带上 multipart boundary；
     *   - 错误时抛 Error（与 request() 风格一致）。
     */
    upload: async (
      noteId: string,
      file: File,
      { signal }: { signal?: AbortSignal } = {},
    ): Promise<{
      id: string;
      url: string;
      imageUrl?: string;
      mimeType: string;
      size: number;
      filename: string;
      category: "image" | "file";
      accessUrls?: Record<string, string>;
    }> => {
      const token = getToken();
      const form = new FormData();
      form.append("file", file);
      form.append("noteId", noteId);
      const res = await fetch(`${getBaseUrl()}/attachments`, {
        method: "POST",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form,
        signal,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `附件上传失败: ${res.status}`);
      }
      const payload = await res.json();
      registerAttachmentAccessResponse(payload);
      return payload;
    },

    /**
     * 拼出一个附件的完整 URL。
     * 本地部署（前端与后端同源或走 vite 代理）时直接返回 `/api/attachments/<id>`
     * 即可；客户端模式若配置了外部 serverUrl，则前缀带上 serverUrl。
     */
    urlFor: (id: string): string => `${getBaseUrl()}/attachments/${id}`,

    /** 删除一份附件。一般用于编辑器内显式删除 + 管理页。 */
    remove: (id: string) =>
      request<{ success: boolean }>(`/attachments/${id}`, { method: "DELETE" }),

    /** 远程图片本地化：服务端安全下载并保存为当前笔记的附件。 */
    importRemoteImage: (
      noteId: string,
      url: string,
      source?: string,
    ): Promise<{
      id: string;
      url: string;
      mimeType: string;
      size: number;
      filename: string;
      category: "image";
      deduplicated?: boolean;
      accessUrls?: Record<string, string>;
    }> =>
      request<{
        id: string;
        url: string;
        mimeType: string;
        size: number;
        filename: string;
        category: "image";
        deduplicated?: boolean;
        accessUrls?: Record<string, string>;
      }>("/attachments/import-remote-image", {
        method: "POST",
        body: JSON.stringify({ noteId, url, source }),
      }).then((payload) => {
        registerAttachmentAccessResponse(payload);
        return payload;
      }),
  },

  // ========== Task Attachments（待办事项的图片附件）==========
  //
  // 与 attachments 区别：
  //   - 不绑定 noteId，按 userId 做 ACL；
  //   - taskId 可空：新建任务时图片先以"孤儿"形式上传拿到 url，后端 task 创建
  //     成功后再 PATCH /:id/bind 把孤儿绑回 task。这样可以在用户点击"创建"
  //     之前就把图片塞到输入框里预览。
  //
  // url 仍然返回相对路径 `/api/task-attachments/<id>`，<img> 直接消费。
  taskAttachments: {
    /**
     * 上传一张任务图片附件。
     * @param file   File 对象（input.files[0] / 粘贴拿到的 File / 拖拽文件）
     * @param taskId 可选——新建任务流程通常先上传后建 task，此时不传，
     *               拿到 id 后再调用 bind() 关联。
     */
    upload: async (
      file: File,
      taskId?: string,
    ): Promise<{ id: string; url: string; mimeType: string; size: number; filename: string }> => {
      const token = getToken();
      const form = new FormData();
      form.append("file", file);
      if (taskId) form.append("taskId", taskId);
      // Y3: 孤儿态（未指定 taskId）时附件的 workspaceId 来自 query；
      //     若指定了 taskId，后端从 task 行继承 workspaceId，query 被忽略。
      const ws = getCurrentWorkspace();
      const qs = !taskId && ws && ws !== "personal"
        ? `?workspaceId=${encodeURIComponent(ws)}`
        : "";
      const res = await fetch(`${getBaseUrl()}/task-attachments${qs}`, {
        method: "POST",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `任务附件上传失败: ${res.status}`);
      }
      return res.json();
    },

    /** 把"孤儿附件"绑定到具体 task（创建 task 后调用）。 */
    bind: (id: string, taskId: string) =>
      request<{ success: boolean }>(`/task-attachments/${id}/bind`, {
        method: "PATCH",
        body: JSON.stringify({ taskId }),
      }),

    /** 删除任务附件。 */
    remove: (id: string) =>
      request<{ success: boolean }>(`/task-attachments/${id}`, { method: "DELETE" }),

    /** 拼出完整 URL（与 attachments 同理）。 */
    urlFor: (id: string): string => `${getBaseUrl()}/task-attachments/${id}`,
  },
};
