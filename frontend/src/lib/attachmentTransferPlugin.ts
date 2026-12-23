import { Capacitor, registerPlugin } from "@capacitor/core";

export interface NativeTransferResult { status: number; body: string }

/** 安卓原生流式传输：文件不经过页面内存。旧安装包、iOS 和鸿蒙没有这个插件。 */
export interface AttachmentTransferPlugin {
  upload(options: { transferId: string; url: string; token: string; path: string; timeoutMs: number }): Promise<NativeTransferResult>;
  download(options: { transferId: string; url: string; token: string; path: string; expectedSize: number; timeoutMs: number }):
    Promise<NativeTransferResult & { size?: number; sha256?: string }>;
  cancel(options: { transferId: string }): Promise<void>;
}

const SLOT = Symbol.for("nowen.nativeAttachmentTransferPlugin");
const plugins = globalThis as unknown as Record<symbol, AttachmentTransferPlugin | undefined>;

export function getAttachmentTransferPlugin(): AttachmentTransferPlugin | null {
  if (!Capacitor.isPluginAvailable?.("AttachmentTransfer")) return null;
  return plugins[SLOT] ??= registerPlugin<AttachmentTransferPlugin>("AttachmentTransfer");
}
