import { useState, type ReactNode } from "react";
import { Copy, Edit2, Flag, Link as LinkIcon, Palette, Paperclip, Shapes, StickyNote, Trash2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { FlowNode, FlowShape } from "@/types";
import DiagramPopover from "@/components/diagram/DiagramPopover";
import MarkerPicker from "@/components/diagram/MarkerPicker";
import NodeLinkForm from "@/components/diagram/NodeLinkForm";
import { resolveNodeAttachments } from "@/lib/diagram/attachments";
import { NODE_COLORS } from "@/lib/diagram/colors";
import { FLOW_SHAPES } from "@/lib/diagram/shapes";
import { MAX_MARKERS_PER_NODE, toggleMindMapMarker } from "@/lib/mindMapMarkers";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { FlowShapeIcon } from "./FlowPalette";

export type FlowNodePanelKind = "shape" | "color" | "markers" | "note" | "link";
export type FlowNodePatch = (node: FlowNode) => Partial<Omit<FlowNode, "id">>;

/** 选中节点的工具条。选中多个时只留对所有节点都有意义的操作。 */
export function FlowNodeToolbar({ nodes, isMobile, openPanel, onOpenPanel, onOpenAttachments, onEdit, onDuplicate, onRemove }: {
  nodes: FlowNode[];
  isMobile: boolean;
  openPanel: FlowNodePanelKind | null;
  onOpenPanel: (kind: FlowNodePanelKind, anchor: HTMLElement) => void;
  onOpenAttachments: (anchor: HTMLElement) => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const [node] = nodes;
  const single = nodes.length === 1;
  const button = (label: string, icon: ReactNode, onClick: (anchor: HTMLElement) => void, options: { panel?: FlowNodePanelKind; className?: string } = {}) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-expanded={options.panel ? openPanel === options.panel : undefined}
      onClick={(event) => onClick(event.currentTarget)}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-md text-tx-secondary transition-colors duration-150 ease-out hover:bg-app-hover",
        isMobile ? "h-10 w-10" : "h-7 w-7",
        options.panel && openPanel === options.panel && "bg-app-active text-accent-primary",
        options.className,
      )}
    >
      {icon}
    </button>
  );
  const panelButton = (kind: FlowNodePanelKind, label: string, icon: ReactNode, className?: string) => (
    button(label, icon, (anchor) => onOpenPanel(kind, anchor), { panel: kind, className })
  );
  return (
    <div className="flex items-center" data-flow-node-toolbar="true">
      {single && button(t("diagram.flow.editText"), <Edit2 size={15} />, onEdit)}
      {single && panelButton("shape", t("diagram.flow.changeShape"), <Shapes size={15} />)}
      {panelButton("color", t("mindMap.nodeColors"), <Palette size={15} />)}
      {single && panelButton("markers", t("mindMap.markers"), <Flag size={15} />)}
      {single && panelButton("note", t("diagram.flow.note"), <StickyNote size={15} />, node.note && "text-blue-500")}
      {single && panelButton("link", t("diagram.flow.link"), <LinkIcon size={15} />, node.link && "text-blue-500")}
      {single && button(t("diagram.attachments.title"), <Paperclip size={15} />, onOpenAttachments, {
        className: resolveNodeAttachments(node.attachments).length > 0 ? "text-blue-500" : undefined,
      })}
      {button(t("diagram.flow.duplicate"), <Copy size={15} />, onDuplicate)}
      {button(t("mindMap.deleteNode"), <Trash2 size={15} />, onRemove, { className: "text-red-500" })}
    </div>
  );
}

/** 备注：改完点保存才写入，避免每个字都进撤销历史。 */
function NoteForm({ value, label, isMobile, onSave }: {
  value: string;
  label: string;
  isMobile: boolean;
  onSave: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value);
  return (
    <form className="space-y-2 p-3" onSubmit={(event) => { event.preventDefault(); onSave(draft.trim()); }}>
      <textarea
        value={draft}
        aria-label={label}
        autoFocus
        rows={5}
        maxLength={5000}
        className={cn(
          "w-full rounded-md border border-app-border bg-app-bg px-2 py-1.5 text-tx-primary outline-none placeholder:text-tx-tertiary focus:border-accent-primary",
          isMobile ? "text-base" : "text-xs",
        )}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="flex justify-end space-x-2">
        {value && (
          <button type="button" className={cn("rounded-md px-3 text-red-500 hover:bg-app-hover", isMobile ? "h-10 text-sm" : "h-7 text-xs")} onClick={() => onSave("")}>
            {t("common.delete")}
          </button>
        )}
        <button type="submit" className={cn("rounded-md bg-accent-primary px-3 font-medium text-tx-inverse hover:opacity-90", isMobile ? "h-10 text-sm" : "h-7 text-xs")}>
          {t("common.save")}
        </button>
      </div>
    </form>
  );
}

export function FlowNodePanel({ kind, nodes, workspaceId, anchor, isMobile, readOnly, onPatch, onOpenNote, onClose }: {
  kind: FlowNodePanelKind;
  nodes: FlowNode[];
  workspaceId?: string | null;
  anchor: HTMLElement;
  isMobile: boolean;
  readOnly: boolean;
  onPatch: (patch: FlowNodePatch) => void;
  onOpenNote: (noteId: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [node] = nodes;
  const titles: Record<FlowNodePanelKind, string> = {
    shape: t("diagram.flow.changeShape"),
    color: t("mindMap.nodeColors"),
    markers: t("mindMap.markers"),
    note: t("diagram.flow.note"),
    link: t("diagram.flow.link"),
  };
  const save = (patch: FlowNodePatch) => { onPatch(patch); onClose(); };

  let content: ReactNode;
  if (kind === "shape") {
    content = (
      <div className="grid grid-cols-2 p-2">
        {(Object.keys(FLOW_SHAPES) as FlowShape[]).map((shape) => (
          <button
            key={shape}
            type="button"
            aria-pressed={node.shape === shape}
            onClick={() => save(() => ({ shape }))}
            className={cn(
              "flex items-center rounded-md px-2 text-tx-secondary hover:bg-app-hover",
              isMobile ? "h-11 text-sm" : "h-8 text-xs",
              node.shape === shape && "bg-app-active text-accent-primary",
            )}
          >
            <span className="mr-2 flex"><FlowShapeIcon shape={shape} size={24} /></span>
            {t(`diagram.flow.shape.${shape}`)}
          </button>
        ))}
      </div>
    );
  } else if (kind === "color") {
    const swatch = cn("m-1 flex items-center justify-center rounded-md border border-black/10 dark:border-white/20", isMobile ? "h-10 w-10" : "h-6 w-6");
    content = (
      <div className="flex flex-wrap p-2">
        <button type="button" aria-label={t("mindMap.clearColor")} title={t("mindMap.clearColor")} className={cn(swatch, "text-tx-tertiary hover:bg-app-hover")} onClick={() => onPatch(() => ({ style: undefined }))}>
          <X size={14} />
        </button>
        {NODE_COLORS.map((color) => (
          <button
            key={color.bg}
            type="button"
            aria-label={color.bg}
            aria-pressed={node.style?.bg === color.bg}
            className={cn(swatch, node.style?.bg === color.bg && "ring-2 ring-accent-primary")}
            style={{ background: color.bg }}
            onClick={() => onPatch(({ style }) => ({ style: { ...style, ...color } }))}
          />
        ))}
      </div>
    );
  } else if (kind === "markers") {
    content = (
      <MarkerPicker
        value={node.markers}
        isMobile={isMobile}
        onToggle={(id) => {
          const { markers, limitReached } = toggleMindMapMarker(node.markers, id);
          if (limitReached) toast.error(t("diagram.markers.limit", { max: MAX_MARKERS_PER_NODE }));
          else onPatch(() => ({ markers: markers.length > 0 ? markers : undefined }));
        }}
      />
    );
  } else if (kind === "note") {
    content = readOnly
      ? <p className="whitespace-pre-wrap break-words p-3 text-sm text-tx-primary">{node.note}</p>
      : <NoteForm value={node.note ?? ""} label={titles.note} isMobile={isMobile} onSave={(value) => save(() => ({ note: value || undefined }))} />;
  } else {
    content = (
      <NodeLinkForm
        value={node.link ?? ""}
        workspaceId={workspaceId}
        isMobile={isMobile}
        onSave={(link) => save(() => ({ link: link || undefined }))}
        onOpenNote={onOpenNote}
      />
    );
  }
  return (
    <DiagramPopover anchor={anchor} title={titles[kind]} isMobile={isMobile} width={kind === "color" ? 244 : 300} onClose={onClose}>
      {content}
    </DiagramPopover>
  );
}
