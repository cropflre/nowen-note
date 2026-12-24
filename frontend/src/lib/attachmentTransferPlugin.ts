import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";

export interface NativeTransferResult { status: number; body: string }

export interface NativeExportResult extends NativeTransferResult { path?: string; size?: number; contentType?: string; contentDisposition?: string }

/** 安卓原生流式传输：文件不经过页面内存。旧安装包、iOS 和鸿蒙没有这个插件。 */
export interface AttachmentTransferPlugin {
  upload(options: { transferId: string; url: string; token: string; path: string; timeoutMs: number }): Promise<NativeTransferResult>;
  download(options: { transferId: string; url: string; token: string; path: string; expectedSize: number; timeoutMs: number }):
    Promise<NativeTransferResult & { size?: number; sha256?: string }>;
  /** 把服务器上现成的文件写到应用缓存目录，timeoutMs 是最多等多久没有新数据。1.6.7 之前的安装包没有这个方法。 */
  downloadExport(options: { transferId: string; url: string; headers: Record<string, string>; timeoutMs: number }): Promise<NativeExportResult>;
  addListener(event: "progress", listener: (progress: { transferId: string; loaded: number; total: number }) => void): Promise<PluginListenerHandle>;
  cancel(options: { transferId: string }): Promise<void>;
}

const SLOT = Symbol.for("nowen.nativeAttachmentTransferPlugin");
const plugins = globalThis as unknown as Record<symbol, AttachmentTransferPlugin | undefined>;

export function getAttachmentTransferPlugin(): AttachmentTransferPlugin | null {
  if (!Capacitor.isPluginAvailable?.("AttachmentTransfer")) return null;
  return plugins[SLOT] ??= registerPlugin<AttachmentTransferPlugin>("AttachmentTransfer");
}
