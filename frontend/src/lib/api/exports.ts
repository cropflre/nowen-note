import { readAiProvenance } from "../aiContentProvenance";
import { folderUnlockRequestHeaders, clearFolderUnlockTokens } from "@/lib/knowledgeTreePassword";
import { request, getToken } from "./client";
import { getCurrentWorkspace, getBaseUrl, fetch } from "./connection";

/** 旧接口和带权限的包由服务器边打包边回答，第一个字节可能要等几分钟。 */
export const PACKAGE_BUILD_WAIT_MS = 10 * 60 * 1000;

export const exportsApi = {
  // Export / Import
  // 与其它集合接口（notes / notebooks / tasks 等）保持一致：
  //   - personal 不带 workspaceId（后端按 NULL 落盘 / 过滤）
  //   - workspace 带 ?workspaceId=<uuid>
  // 调用方也可以显式传 workspaceId 覆盖（DataManager 拆"个人空间 / 工作区" Tab 后会用到）。
  getExportNotes: (workspaceId?: string) => {
    const ws = workspaceId ?? getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<any[]>(`/export/notes${qs}`);
  },
  createMarkdownExportJob: (
    notes: Array<{
      id: string;
      title: string;
      notebookName: string | null;
      createdAt: string;
      updatedAt: string;
      contentFormat?: string;
      markdown: string;
      inlineAssets?: Array<{ relPath: string; base64: string }>;
    }>,
    options?: {
      inlineImages?: boolean;
      workspaceId?: string;
      layout?: "notebooks" | "flat";
      filenameBase?: string;
    },
  ) => {
    const params = new URLSearchParams();
    if (options?.workspaceId && options.workspaceId !== "personal") {
      params.set("workspaceId", options.workspaceId);
    }
    const qs = params.toString() ? `?${params.toString()}` : "";
    const submit = () => request<{
      job: {
        id: string;
        state: "queued" | "building" | "ready" | "error";
        current: number;
        total: number;
        message: string;
        filename?: string;
        downloadToken?: string;
        warnings: number;
      };
    }>(`/export/markdown-package/jobs${qs}`, {
      method: "POST",
      body: JSON.stringify({
        notes,
        inlineImages: options?.inlineImages === true,
        layout: options?.layout,
        filenameBase: options?.filenameBase,
      }),
    });
    if (!notes.some(note => readAiProvenance(note.markdown))) return submit();
    return request<{ aiContentLabels?: string }>("/export/markdown-package/capabilities").then(capability => {
      if (capability.aiContentLabels !== "v1") throw new Error("AI 内容导出需要支持标识的新版本服务器");
      return submit();
    });
  },
  getMarkdownExportJob: (jobId: string) =>
    request<{
      job: {
        id: string;
        state: "queued" | "building" | "ready" | "error";
        current: number;
        total: number;
        message: string;
        filename?: string;
        downloadToken?: string;
        warnings: number;
      };
    }>(`/export/markdown-package/jobs/${encodeURIComponent(jobId)}`),
  downloadMarkdownExport: (downloadToken: string, filename?: string) => {
    const a = document.createElement("a");
    a.href = `${getBaseUrl()}/export/download/${encodeURIComponent(downloadToken)}`;
    a.download = filename || "nowen-note.zip";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  },
  stageGeneratedExport: async (blob: Blob, filename: string) => {
    const token = getToken();
    const res = await fetch(`${getBaseUrl()}/export/download-jobs`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": blob.type || "application/octet-stream",
        "X-Export-Filename": encodeURIComponent(filename),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: blob,
    });
    if (!res.ok) {
      const error = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      throw new Error(error.error || `HTTP ${res.status}`);
    }
    return res.json() as Promise<{ downloadToken: string; filename: string; size: number }>;
  },
  /**
   * 导出 Nowen 数据包（.nowen.zip），支持真实打包、压缩与下载进度回调。
   * 手机上直接存到本机，只返回 saved（用户取消时为 false），不把内容交给页面。
   */
  downloadNowenPackage: async (opts?: {
    workspaceId?: string;
    notebookId?: string;
    includeSubNotebooks?: boolean;
    includeTrashed?: boolean;
    onProgress?: (progress: {
      phase: "preparing" | "attachments" | "packing" | "compressing" | "downloading" | "done" | "error";
      percent: number;
      current?: number;
      total?: number;
      loadedBytes?: number;
      totalBytes?: number;
      stats?: { notes: number; attachments: number; warnings: number };
      message?: string;
    }) => void;
  }) => {
    const ws = opts?.workspaceId ?? getCurrentWorkspace();
    const onProgress = opts?.onProgress;
    const token = getToken();
    const authHeaders = { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...folderUnlockRequestHeaders() };

    /** 手机把包直接写到本机，几百 MB 也不经过页面内存；其他平台返回 null，由页面读取。 */
    const saveOnPhone = async (address: string, basePercent: number, spanPercent: number, waitMs?: number) => {
      const { canUseAndroidFiles, saveServerAndroidFile } = await import("@/lib/androidFileActions");
      if (!canUseAndroidFiles()) return null;
      const saved = await saveServerAndroidFile({
        url: address,
        headers: folderUnlockRequestHeaders(),
        waitMs,
        onProgress: (loadedBytes, totalBytes) => onProgress?.({
          phase: "downloading",
          percent: Math.min(99, Math.round(basePercent + (totalBytes ? loadedBytes / totalBytes : 0.5) * spanPercent)),
          loadedBytes,
          totalBytes: totalBytes || undefined,
        }),
      });
      return { saved };
    };

    const readResponseWithProgress = async (res: Response, basePercent: number, spanPercent: number) => {
      const contentDisp = res.headers.get("Content-Disposition") || "";
      const filenameMatch = /filename\*?=(?:UTF-8'')?([^;\n]*)/i.exec(contentDisp);
      const filename = filenameMatch ? decodeURIComponent(filenameMatch[1].replace(/"/g, "")) : "nowen-package.nowen.zip";
      const totalBytesHeader = Number(res.headers.get("Content-Length") || 0);
      const totalBytes = Number.isFinite(totalBytesHeader) && totalBytesHeader > 0 ? totalBytesHeader : undefined;

      if (!onProgress || !res.body || typeof res.body.getReader !== "function") {
        const blob = await res.blob();
        return { blob, filename };
      }

      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let loadedBytes = 0;
      onProgress({ phase: "downloading", percent: basePercent, loadedBytes: 0, totalBytes });
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          loadedBytes += value.byteLength;
          const dlRatio = totalBytes ? Math.min(1, loadedBytes / totalBytes) : 0.5;
          onProgress({
            phase: "downloading",
            percent: Math.min(99, Math.round(basePercent + dlRatio * spanPercent)),
            loadedBytes,
            totalBytes,
          });
        }
      }
      const blob = new Blob(chunks as BlobPart[], { type: res.headers.get("Content-Type") || "application/zip" });
      return { blob, filename };
    };

    const fallbackDirectDownload = async () => {
      const params = new URLSearchParams();
      if (ws && ws !== "personal") params.set("workspaceId", ws);
      if (opts?.notebookId) params.set("notebookId", opts.notebookId);
      if (opts?.includeSubNotebooks !== undefined) params.set("includeSubNotebooks", String(opts.includeSubNotebooks));
      if (opts?.includeTrashed) params.set("includeTrashed", "true");
      const qs = params.toString() ? `?${params.toString()}` : "";
      onProgress?.({ phase: "preparing", percent: 15 });
      const address = `${getBaseUrl()}/export/nowen-package${qs}`;
      const onPhone = await saveOnPhone(address, 50, 49, PACKAGE_BUILD_WAIT_MS);
      if (onPhone) {
        if (onPhone.saved) onProgress?.({ phase: "done", percent: 100 });
        return onPhone;
      }
      const res = await fetch(address, {
        credentials: "include",
        headers: authHeaders,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Export failed", code: "" }));
        if (err.code === "FOLDER_UNLOCK_REQUIRED") clearFolderUnlockTokens();
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const result = await readResponseWithProgress(res, 50, 49);
      const stats = {
        notes: Number(res.headers.get("X-Export-Notes") || 0),
        attachments: Number(res.headers.get("X-Export-Attachments") || 0),
        warnings: Number(res.headers.get("X-Export-Warnings") || 0),
      };
      onProgress?.({ phase: "done", percent: 100, stats });
      return { ...result, stats };
    };

    if (!onProgress) {
      return fallbackDirectDownload();
    }

    onProgress({ phase: "preparing", percent: 2 });
    const startRes = await fetch(`${getBaseUrl()}/export/nowen-package/jobs`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        workspaceId: ws && ws !== "personal" ? ws : undefined,
        notebookId: opts?.notebookId,
        includeSubNotebooks: opts?.includeSubNotebooks,
        includeTrashed: opts?.includeTrashed,
      }),
    });

    if (startRes.status === 404) {
      return fallbackDirectDownload();
    }
    if (!startRes.ok) {
      const err = await startRes.json().catch(() => ({ error: "Export failed", code: "" }));
      if (err.code === "FOLDER_UNLOCK_REQUIRED") clearFolderUnlockTokens();
      throw new Error(err.error || `HTTP ${startRes.status}`);
    }

    const started = await startRes.json() as { jobId: string };
    let finalStats: { notes: number; attachments: number; warnings: number } | undefined;

    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      const statusRes = await fetch(`${getBaseUrl()}/export/nowen-package/jobs/${encodeURIComponent(started.jobId)}`, {
        credentials: "include",
        headers: authHeaders,
      });
      if (!statusRes.ok) {
        const err = await statusRes.json().catch(() => ({ error: "Export failed", code: "" }));
        throw new Error(err.error || `HTTP ${statusRes.status}`);
      }
      const status = await statusRes.json() as {
        phase: "preparing" | "attachments" | "packing" | "compressing" | "ready" | "error";
        percent: number;
        current: number;
        total: number;
        stats?: { notes: number; attachments: number; warnings: number };
        error?: string;
        errorCode?: string;
      };
      if (status.phase === "error") {
        if (status.errorCode === "FOLDER_UNLOCK_REQUIRED") clearFolderUnlockTokens();
        throw new Error(status.error || "Export failed");
      }
      if (status.phase === "ready") {
        finalStats = status.stats;
        onProgress({ phase: "downloading", percent: 88, stats: finalStats });
        break;
      }
      const mappedPercent = Math.max(2, Math.min(86, Math.round((status.percent / 100) * 86)));
      onProgress({
        phase: status.phase,
        percent: mappedPercent,
        current: status.current,
        total: status.total,
      });
    }

    const address = `${getBaseUrl()}/export/nowen-package/jobs/${encodeURIComponent(started.jobId)}/download`;
    const onPhone = await saveOnPhone(address, 88, 12);
    if (onPhone) {
      if (onPhone.saved) onProgress({ phase: "done", percent: 100, stats: finalStats });
      return onPhone;
    }
    const dlRes = await fetch(address, {
      credentials: "include",
      headers: authHeaders,
    });
    if (!dlRes.ok) {
      const err = await dlRes.json().catch(() => ({ error: "Download failed", code: "" }));
      throw new Error(err.error || `HTTP ${dlRes.status}`);
    }
    const result = await readResponseWithProgress(dlRes, 88, 12);
    const stats = finalStats ?? {
      notes: Number(dlRes.headers.get("X-Export-Notes") || 0),
      attachments: Number(dlRes.headers.get("X-Export-Attachments") || 0),
      warnings: Number(dlRes.headers.get("X-Export-Warnings") || 0),
    };
    onProgress({ phase: "done", percent: 100, stats });
    return { ...result, stats };
  },
};
