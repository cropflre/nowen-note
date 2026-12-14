import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeftRight, ArrowRight, Minus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { DiagramSide } from "@/types";
import type { DiagramArrow } from "@/lib/diagram/connector";
import { cn } from "@/lib/utils";

export interface DiagramLineValue {
  label: string;
  line: "solid" | "dashed";
  arrow: DiagramArrow;
  color: string;
  /** 不传则不显示“曲线 / 折线”切换。 */
  route?: "curve" | "orthogonal";
  fromSide?: DiagramSide;
  toSide?: DiagramSide;
}

export type DiagramLinePatch = { [Key in keyof DiagramLineValue]?: DiagramLineValue[Key] | undefined };

const LINE_COLORS = [
  { value: "#f59e0b", labelKey: "diagram.colors.orange" },
  { value: "#ef4444", labelKey: "diagram.colors.red" },
  { value: "#22c55e", labelKey: "diagram.colors.green" },
  { value: "#3b82f6", labelKey: "diagram.colors.blue" },
  { value: "#06b6d4", labelKey: "diagram.colors.cyan" },
  { value: "#8b5cf6", labelKey: "diagram.colors.purple" },
  { value: "#64748b", labelKey: "diagram.colors.gray" },
];

const ARROWS: Array<{ value: DiagramArrow; labelKey: string; icon: typeof ArrowRight }> = [
  { value: "end", labelKey: "diagram.line.arrowEnd", icon: ArrowRight },
  { value: "both", labelKey: "diagram.line.arrowBoth", icon: ArrowLeftRight },
  { value: "none", labelKey: "diagram.line.arrowNone", icon: Minus },
];

const SIDES: Array<{ value: DiagramSide | undefined; labelKey: string }> = [
  { value: undefined, labelKey: "diagram.line.sideAuto" },
  { value: "top", labelKey: "diagram.line.sideTop" },
  { value: "right", labelKey: "diagram.line.sideRight" },
  { value: "bottom", labelKey: "diagram.line.sideBottom" },
  { value: "left", labelKey: "diagram.line.sideLeft" },
];

function Glyph({ d, dashed }: { d: string; dashed?: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} strokeDasharray={dashed ? "2.6 2.6" : undefined} />
    </svg>
  );
}

/** 文字先留在本地，回车或失焦才提交，避免每个字都进撤销历史。 */
function LabelInput({ value, isMobile, onCommit }: { value: string; isMobile: boolean; onCommit: (value: string) => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value);
  const cancelledRef = useRef(false);
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      value={draft}
      maxLength={200}
      aria-label={t("diagram.line.label")}
      placeholder={t("diagram.line.labelPlaceholder")}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        const next = draft.trim();
        if (cancelledRef.current) setDraft(value);
        else if (next !== value) onCommit(next);
        cancelledRef.current = false;
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          event.stopPropagation();
          cancelledRef.current = true;
          event.currentTarget.blur();
        }
      }}
      className={cn(
        "min-w-0 rounded-md border border-app-border bg-app-bg px-2 text-tx-primary outline-none placeholder:text-tx-tertiary focus:border-accent-primary",
        isMobile ? "h-10 flex-1 text-sm" : "h-7 w-36 text-xs",
      )}
    />
  );
}

/** 连线样式工具条，脑图关系线和流程图连线共用。 */
export default function DiagramLineToolbar({ value, isMobile, onChange, onDelete }: {
  value: DiagramLineValue;
  isMobile: boolean;
  onChange: (patch: DiagramLinePatch) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [panel, setPanel] = useState<"arrow" | "color" | "sides" | null>(null);

  const button = (options: {
    key: string; label: string; active?: boolean; pressed?: boolean; expanded?: boolean; onClick: () => void; children: ReactNode; className?: string;
  }) => (
    <button
      key={options.key}
      type="button"
      aria-label={options.label}
      title={options.label}
      aria-pressed={options.pressed}
      aria-expanded={options.expanded}
      onClick={options.onClick}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-md text-tx-secondary transition-colors duration-150 ease-out hover:bg-app-hover",
        isMobile ? "h-10 min-w-10 px-1" : "h-7 min-w-7 px-1",
        (options.active || options.pressed || options.expanded) && "bg-app-active text-accent-primary",
        options.className,
      )}
    >
      {options.children}
    </button>
  );
  const togglePanel = (next: "arrow" | "color" | "sides") => setPanel((current) => current === next ? null : next);
  const divider = <span className="mx-0.5 h-4 w-px shrink-0 bg-app-border" />;
  const ArrowIcon = (ARROWS.find((arrow) => arrow.value === value.arrow) ?? ARROWS[0]).icon;

  const sideRow = (field: "fromSide" | "toSide", label: string) => (
    <div className="flex items-center" role="group" aria-label={label}>
      <span className="w-10 shrink-0 text-[11px] text-tx-tertiary">{label}</span>
      {SIDES.map((side) => button({
        key: side.labelKey,
        label: `${label} ${t(side.labelKey)}`,
        pressed: value[field] === side.value,
        onClick: () => onChange({ [field]: side.value }),
        children: <span className="px-1 text-xs">{t(side.labelKey)}</span>,
      }))}
    </div>
  );

  return (
    <div className="text-tx-primary" data-diagram-line-toolbar="true">
      <div className={cn("flex items-center", isMobile && "flex-wrap")}>
        <LabelInput value={value.label} isMobile={isMobile} onCommit={(label) => onChange({ label: label || undefined })} />
        {isMobile ? <span className="basis-full" /> : divider}
        {button({ key: "solid", label: t("diagram.line.solid"), pressed: value.line === "solid", onClick: () => onChange({ line: "solid" }), children: <Glyph d="M1.5 8h13" /> })}
        {button({ key: "dashed", label: t("diagram.line.dashed"), pressed: value.line === "dashed", onClick: () => onChange({ line: "dashed" }), children: <Glyph d="M1.5 8h13" dashed /> })}
        {value.route && (
          <>
            {divider}
            {button({ key: "curve", label: t("diagram.line.curve"), pressed: value.route === "curve", onClick: () => onChange({ route: "curve" }), children: <Glyph d="M2 12C7 12 9 4 14 4" /> })}
            {button({ key: "orthogonal", label: t("diagram.line.orthogonal"), pressed: value.route === "orthogonal", onClick: () => onChange({ route: "orthogonal" }), children: <Glyph d="M2 12h6V4h6" /> })}
          </>
        )}
        {divider}
        {button({ key: "arrow", label: t("diagram.line.arrow"), expanded: panel === "arrow", onClick: () => togglePanel("arrow"), children: <ArrowIcon size={16} /> })}
        {button({
          key: "color",
          label: t("diagram.line.color"),
          expanded: panel === "color",
          onClick: () => togglePanel("color"),
          children: <span className="h-4 w-4 rounded-full border border-black/10 dark:border-white/20" style={{ background: value.color }} />,
        })}
        {button({ key: "sides", label: t("diagram.line.sides"), expanded: panel === "sides", onClick: () => togglePanel("sides"), children: <Glyph d="M5 5h6v6H5zM8 1.5V5M8 11v3.5M1.5 8H5M11 8h3.5" /> })}
        {divider}
        {button({ key: "delete", label: t("diagram.line.remove"), onClick: onDelete, className: "text-red-500", children: <Trash2 size={15} /> })}
      </div>
      {panel === "arrow" && (
        <div className="mt-1.5 flex border-t border-app-border pt-1.5">
          {ARROWS.map((arrow) => button({
            key: arrow.value,
            label: t(arrow.labelKey),
            pressed: value.arrow === arrow.value,
            onClick: () => onChange({ arrow: arrow.value }),
            children: <span className="flex items-center px-1 text-xs"><arrow.icon size={14} className="mr-1" />{t(arrow.labelKey)}</span>,
          }))}
        </div>
      )}
      {panel === "color" && (
        <div className="mt-1.5 flex border-t border-app-border pt-1.5">
          {LINE_COLORS.map((color) => button({
            key: color.value,
            label: t(color.labelKey),
            pressed: value.color.toLowerCase() === color.value,
            onClick: () => onChange({ color: color.value }),
            children: <span className="h-4 w-4 rounded-full border border-black/10 dark:border-white/20" style={{ background: color.value }} />,
          }))}
        </div>
      )}
      {panel === "sides" && (
        <div className="mt-1.5 space-y-0.5 border-t border-app-border pt-1.5">
          {sideRow("fromSide", t("diagram.line.fromSide"))}
          {sideRow("toSide", t("diagram.line.toSide"))}
        </div>
      )}
    </div>
  );
}
