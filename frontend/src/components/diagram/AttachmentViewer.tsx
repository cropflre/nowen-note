import { useEffect, useRef, useState } from "react";
import { Download, Loader2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { LoadOnDemand } from "@/components/BuiltinModuleView";
import { api, resolveAttachmentUrl } from "@/lib/api";
import { downloadAttachment } from "@/lib/downloadFile";
import type { DiagramAttachment, FileDetail } from "@/types";
import { useDismissLayer, useLayerFocus } from "./useDiagramLayer";

// PDF、Office 解析器按需加载，打开附件时才需要。
const loadAttachmentPreview = () => import("@/components/attachmentPreview/AttachmentPreview");

/** 查看和下载节点附件。图里只存文件编号，每次打开都重新取带签名的地址，权限由服务端当场判断。 */
export default function AttachmentViewer({ attachment, onClose }: { attachment: DiagramAttachment; onClose: () => void }) {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLDivElement>(null);
  const [detail, setDetail] = useState<FileDetail | null>(null);
  const [problem, setProblem] = useState<"unavailable" | "pending" | "loadFailed" | "downloadFailed" | null>(null);
  useDismissLayer(onClose);
  useLayerFocus(panelRef);

  useEffect(() => {
    let current = true;
    api.mindMapFiles.get(attachment.id).then(
      (file) => {
        if (!current) return;
        if (file.contentPending) setProblem("pending");
        else setDetail(file);
      },
      (error: { status?: number }) => {
        if (current) setProblem(error?.status === 404 ? "unavailable" : "loadFailed");
      },
    );
    return () => { current = false; };
  }, [attachment.id]);

  const name = detail?.filename ?? attachment.name;
  const url = detail ? resolveAttachmentUrl(detail.url) : "";
  const loading = (
    <div className="flex h-40 items-center justify-center text-tx-tertiary"><Loader2 size={20} className="animate-spin" /></div>
  );
  return (
    <div
      className="fixed inset-0 z-[10050] flex items-center justify-center bg-zinc-950/55 sm:p-4"
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={name}
        tabIndex={-1}
        className="flex h-full w-full flex-col overflow-hidden bg-app-elevated shadow-2xl outline-none sm:h-[86vh] sm:max-w-4xl sm:rounded-2xl sm:border sm:border-app-border"
      >
        <div
          className="flex shrink-0 items-center border-b border-app-border px-3 pb-2"
          style={{ paddingTop: "calc(var(--safe-area-top, 0px) + 8px)" }}
        >
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-tx-primary" title={name}>{name}</span>
          {detail && (
            <button
              type="button"
              className="ml-2 flex h-9 shrink-0 items-center rounded-md px-2.5 text-xs text-tx-secondary hover:bg-app-hover"
              onClick={() => {
                setProblem(null);
                downloadAttachment(url, name).catch(() => setProblem("downloadFailed"));
              }}
            >
              <Download size={15} className="mr-1.5" />
              {t("diagram.attachments.download")}
            </button>
          )}
          <button
            type="button"
            aria-label={t("diagram.close")}
            title={t("diagram.close")}
            className="ml-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-tx-secondary hover:bg-app-hover"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        {problem && <p role="alert" className="px-4 py-3 text-sm text-tx-secondary">{t(`diagram.attachments.${problem}`)}</p>}
        <div
          className="min-h-0 flex-1 overflow-auto overscroll-contain"
          style={{ paddingBottom: "var(--safe-area-bottom, 0px)" }}
        >
          {detail ? (
            <LoadOnDemand<{
              url: string;
              filename: string;
              mimeType: string;
              size: number;
              heightClass?: string;
              imgMaxHeightClass?: string;
            }>
              id={`diagram-preview-${attachment.id}`}
              name={name}
              load={loadAttachmentPreview}
              url={url}
              filename={name}
              mimeType={detail.mimeType}
              size={detail.size}
              heightClass="min-h-[60vh]"
              imgMaxHeightClass="max-h-[78vh]"
            />
          ) : !problem && loading}
        </div>
      </div>
    </div>
  );
}
