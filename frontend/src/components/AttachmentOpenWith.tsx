import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AppWindow, Loader2, Share2 } from "lucide-react";
import { api, getBaseUrl, getCurrentWorkspace } from "@/lib/api";
import { canUseAndroidFiles, handOverAndroidFile, type AndroidFileRequest } from "@/lib/androidFileActions";
import { getDesktopAttachmentOpener, type DesktopAttachmentKind } from "@/lib/desktopBridge";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

export function useAttachmentOpenWith() {
  const { t } = useTranslation();
  const open = getDesktopAttachmentOpener();
  if (!open) return null;

  return async (attachmentId: string, kind: DesktopAttachmentKind = "attachments") => {
    try {
      const apiBase = getBaseUrl();
      const scope = getOfflineQueueStorageKey();
      const workspace = getCurrentWorkspace();
      let signature: Record<string, string> | undefined;
      if (kind === "attachments") {
        const detail = await api.files.get(attachmentId);
        if (scope !== getOfflineQueueStorageKey() || workspace !== getCurrentWorkspace() || apiBase !== getBaseUrl()) return;
        const signed = detail.accessUrls?.[attachmentId];
        if (detail.id !== attachmentId || !signed) throw new Error("NO_ATTACHMENT_ACCESS");
        signature = Object.fromEntries(new URL(signed, apiBase).searchParams);
      } else if (kind === "diary/attachments") {
        await api.diaryImages.sign([attachmentId]).catch(() => {});
        if (scope !== getOfflineQueueStorageKey() || workspace !== getCurrentWorkspace() || apiBase !== getBaseUrl()) return;
        const params = new URL(api.diaryImages.urlFor(attachmentId), apiBase).searchParams;
        // 旧版服务端的说说附件没有签名。
        if (params.has("sig")) signature = Object.fromEntries(params);
      }
      toast.info(t("attachmentDetail.preparingCopy"));
      const result = await open({ attachmentId, apiBase, kind, signature });
      if (!result.ok && result.error !== "CANCELLED") toast.error(t("attachmentDetail.openWithFailed"));
    } catch {
      toast.error(t("attachmentDetail.openWithFailed"));
    }
  };
}

export function AttachmentOpenWith({ id, kind, showLabel, className }: {
  id: string | null;
  kind?: DesktopAttachmentKind;
  showLabel?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const open = useAttachmentOpenWith();
  const [busy, setBusy] = useState(false);
  if (!id || !open) return null;
  const label = t("attachmentDetail.openWith");
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={busy}
      className={cn("inline-flex shrink-0 items-center justify-center gap-1 rounded-md p-1.5 text-tx-secondary hover:bg-app-hover hover:text-tx-primary disabled:opacity-50", className)}
      onClick={() => {
        setBusy(true);
        void open(id, kind).finally(() => setBusy(false));
      }}
    >
      {busy ? <Loader2 size={14} className="motion-safe:animate-spin" /> : <AppWindow size={14} />}
      {showLabel && label}
    </button>
  );
}

/** 安卓：用其他应用打开、分享。其他平台不显示。 */
export function AndroidFileHandOver({ file, className }: { file: AndroidFileRequest; className?: string }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  // blob: 是加密笔记等只在页面里解开的内容，不交给其他应用。
  if (!canUseAndroidFiles() || /^(?:blob|data):/i.test(file.url)) return null;
  const run = (action: "open" | "share") => {
    setBusy(true);
    void handOverAndroidFile(action, file).finally(() => setBusy(false));
  };
  const button = "inline-flex min-h-9 flex-1 items-center justify-center gap-1 rounded-md border border-app-border px-3 text-xs text-tx-secondary hover:bg-app-hover disabled:opacity-50";
  return (
    <div className={cn("flex gap-2", className)}>
      <button type="button" disabled={busy} className={button} onClick={() => run("open")}>
        {busy ? <Loader2 size={14} className="motion-safe:animate-spin" /> : <AppWindow size={14} />}
        {t("androidFiles.openWith")}
      </button>
      <button type="button" disabled={busy} className={button} onClick={() => run("share")}>
        <Share2 size={14} />
        {t("androidFiles.share")}
      </button>
    </div>
  );
}
