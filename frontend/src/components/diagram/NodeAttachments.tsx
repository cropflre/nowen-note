import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileText, FolderOpen, Image as ImageIcon, Loader2, Music, Upload, Video, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import AttachmentLibraryPicker from "@/components/AttachmentLibraryPicker";
import { api } from "@/lib/api";
import { MAX_ATTACHMENTS_PER_NODE } from "@/lib/diagram/attachments";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { DiagramAttachment, FileItem, MindMap } from "@/types";
import AttachmentViewer from "./AttachmentViewer";
import DiagramPopover from "./DiagramPopover";
import { isolatePointerEvents } from "./isolateEvents";
import { useDismissLayer, useLayerFocus } from "./useDiagramLayer";

/** added：已挂到节点上；limit：节点已满；gone：图已关闭、切换，或节点已删除。 */
export type AddAttachmentResult = "added" | "limit" | "gone";

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function FileKindIcon({ mimeType }: { mimeType: string }) {
  const Icon = mimeType.startsWith("image/") ? ImageIcon
    : mimeType.startsWith("video/") ? Video
      : mimeType.startsWith("audio/") ? Music : FileText;
  return <Icon size={16} className="mr-2 shrink-0 text-tx-tertiary" />;
}

/** 节点附件面板，脑图和流程图共用：文件列表、上传、从文件管理选择、查看。移除只去掉引用，不删文件。 */
export default function NodeAttachments({
  map, attachments, anchor, isMobile, canEdit, unavailable, onAdd, onRemove, onClose,
}: {
  map: Pick<MindMap, "id" | "workspaceId">;
  attachments: DiagramAttachment[];
  anchor: HTMLElement | null;
  isMobile: boolean;
  canEdit: boolean;
  unavailable?: MindMap["attachmentsUnavailable"];
  onAdd: (file: DiagramAttachment) => AddAttachmentResult;
  onRemove: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<"list" | "library" | DiagramAttachment>("list");
  const [uploading, setUploading] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const openRef = useRef(true);
  useEffect(() => {
    openRef.current = true;
    return () => { openRef.current = false; };
  }, []);
  useDismissLayer(() => setView("list"), view === "library");
  useLayerFocus();

  // 上传期间面板可能已经关掉，结果改用提示条告诉用户。
  const report = (message: string) => {
    if (openRef.current) setErrors((current) => [...current, message]);
    else toast.error(message);
  };
  const limitMessage = t("diagram.attachments.limit", { max: MAX_ATTACHMENTS_PER_NODE });
  const add = ({ id, filename, mimeType, size }: FileItem) => {
    const result = onAdd({ id, name: filename, mimeType, size });
    if (result === "limit") report(limitMessage);
    else if (result === "gone") report(t("diagram.attachments.notAttached", { name: filename }));
  };
  const upload = async (files: File[]) => {
    const room = MAX_ATTACHMENTS_PER_NODE - attachments.length;
    setErrors(files.length > room ? [limitMessage] : []);
    for (const file of files.slice(0, room)) {
      setUploading(file.name);
      try {
        add(await api.mindMapFiles.upload(map, file));
      } catch (error) {
        report(t("diagram.attachments.uploadFailed", { name: file.name, reason: error instanceof Error ? error.message : String(error) }));
      }
    }
    setUploading("");
  };

  if (view !== "list") {
    return createPortal(
      <div {...isolatePointerEvents} onKeyDown={(event) => event.stopPropagation()}>
        {view === "library" ? (
          <AttachmentLibraryPicker
            open
            mindMapId={map.id}
            workspaceId={map.workspaceId}
            onClose={() => setView("list")}
            onSelect={(file) => { setErrors([]); add(file); setView("list"); }}
          />
        ) : <AttachmentViewer attachment={view} onClose={() => setView("list")} />}
      </div>,
      document.body,
    );
  }

  const full = attachments.length >= MAX_ATTACHMENTS_PER_NODE;
  const actionClass = cn(
    "flex flex-1 items-center justify-center rounded-md border border-app-border px-2 text-tx-primary hover:bg-app-hover disabled:opacity-50",
    isMobile ? "h-11 text-sm" : "h-8 text-xs",
  );
  return (
    <DiagramPopover anchor={anchor} title={t("diagram.attachments.title")} isMobile={isMobile} width={300} onClose={onClose}>
      <div className="p-2" data-node-attachments="true">
        {attachments.length === 0 && <p className="px-2 py-3 text-center text-xs text-tx-tertiary">{t("diagram.attachments.empty")}</p>}
        <ul>
          {attachments.map((file) => (
            <li key={file.id} className="flex items-center rounded-md hover:bg-app-hover">
              <button
                type="button"
                title={file.name}
                className={cn("flex min-w-0 flex-1 items-center px-2 text-left", isMobile ? "h-12" : "h-10")}
                onClick={() => setView(file)}
              >
                <FileKindIcon mimeType={file.mimeType} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs text-tx-primary">{file.name}</span>
                  <span className="block text-[10px] text-tx-tertiary">{formatSize(file.size)}</span>
                </span>
              </button>
              {canEdit && (
                <button
                  type="button"
                  aria-label={t("diagram.attachments.remove", { name: file.name })}
                  title={t("diagram.attachments.removeHint")}
                  className={cn("flex shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:text-red-500", isMobile ? "h-11 w-11" : "h-8 w-8")}
                  onClick={() => onRemove(file.id)}
                >
                  <X size={14} />
                </button>
              )}
            </li>
          ))}
        </ul>
        {uploading && (
          <p role="status" className="flex items-center px-2 py-2 text-xs text-tx-secondary">
            <Loader2 size={13} className="mr-2 shrink-0 animate-spin" />
            <span className="min-w-0 truncate">{t("diagram.attachments.uploading", { name: uploading })}</span>
          </p>
        )}
        {errors.length > 0 && (
          <div role="alert" className="space-y-1 px-2 py-2 text-xs text-red-500">
            {errors.map((message, index) => <p key={index} className="break-words">{message}</p>)}
          </div>
        )}
        {canEdit && (unavailable ? (
          <p className="px-2 py-2 text-xs text-tx-tertiary">
            {t(unavailable === "FEATURE_DISABLED" ? "diagram.attachments.featureDisabled" : "diagram.attachments.syncUnsupported")}
          </p>
        ) : (
          <div className="mt-1 flex space-x-2 border-t border-app-border pt-2">
            <button type="button" disabled={full || !!uploading} className={actionClass} onClick={() => inputRef.current?.click()}>
              <Upload size={14} className="mr-1.5 shrink-0" />{t("diagram.attachments.upload")}
            </button>
            <button type="button" disabled={full || !!uploading} className={actionClass} onClick={() => setView("library")}>
              <FolderOpen size={14} className="mr-1.5 shrink-0" />{t("diagram.attachments.library")}
            </button>
            <input
              ref={inputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                void upload(files);
              }}
            />
          </div>
        ))}
      </div>
    </DiagramPopover>
  );
}
