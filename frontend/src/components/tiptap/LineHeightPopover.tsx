import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Eraser, ChevronDown, Rows3 } from "lucide-react";
import { cn } from "@/lib/utils";
import { LINE_HEIGHT_PRESETS } from "@/components/LineHeightExtension";
import { useTranslation } from "react-i18next";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";

const LINE_HEIGHT_ATTR_TYPES = ["paragraph", "heading", "listItem", "taskItem", "blockquote", "tableCell", "tableHeader"];

function getCurrentLineHeight(editor: any): string | null {
  for (const type of LINE_HEIGHT_ATTR_TYPES) {
    const value = editor.getAttributes(type)?.lineHeight;
    if (value) return value;
  }
  return null;
}

interface LineHeightPopoverProps {
  editor: any;
  iconSize?: number;
  compact?: boolean;
}
export function LineHeightPopover({ editor, iconSize = 15, compact = false }: LineHeightPopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const currentLineHeight = getCurrentLineHeight(editor);

  useEffect(() => {
    if (!open || !btnRef.current) return;
    const update = () => {
      const r = btnRef.current!.getBoundingClientRect();
      const POP_W = 180;
      let left = r.left;
      if (left + POP_W > window.innerWidth - 8) left = window.innerWidth - POP_W - 8;
      if (left < 8) left = 8;
      setPos({ top: r.bottom + 4, left });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  useMobileBackClose(open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const onInteract = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target)) return;
      if (popRef.current?.contains(target)) return;
      if ((target as Element)?.closest?.('[data-popover]')) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onInteract, true);
    return () => document.removeEventListener("mousedown", onInteract, true);
  }, [open]);

  const apply = (value: string) => {
    editor.chain().focus().setLineHeight(value).run();
    setOpen(false);
  };
  const clear = () => {
    editor.chain().focus().unsetLineHeight().run();
    setOpen(false);
  };

  const btnSize = compact ? 14 : iconSize;
  const currentPreset = LINE_HEIGHT_PRESETS.find((preset) => preset.value === currentLineHeight);
  const currentLabel = currentPreset && t(`editorToolbar.lineHeights.${currentPreset.key}`);

  return (
    <div ref={ref} className="relative" onMouseDown={(e) => e.preventDefault()}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        title={currentLineHeight ? t("editorToolbar.lineHeightValue", { value: currentLabel || currentLineHeight }) : t("editorToolbar.lineHeight")}
        className={cn(
          "p-1.5 rounded-md transition-colors flex items-center gap-0.5",
          currentLineHeight
            ? "bg-accent-primary/20 text-accent-primary"
            : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
        )}
      >
        <Rows3 size={btnSize} />
        <ChevronDown size={10} className="opacity-60" />
      </button>
      {open && createPortal(
        <div
          ref={popRef}
          style={{ position: "fixed", top: pos.top, left: pos.left }}
          className="z-[100] w-[180px] p-2 rounded-lg shadow-lg bg-app-elevated border border-app-border"
          data-popover=""
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="text-[11px] text-tx-tertiary px-1 pb-1">{t("editorToolbar.lineHeight")}</div>
          <div className="space-y-1">
            {LINE_HEIGHT_PRESETS.map((preset) => (
              <button
                key={preset.key}
                type="button"
                onClick={() => apply(preset.value)}
                className={cn(
                  "w-full px-2 py-1.5 rounded text-left hover:bg-app-hover flex items-center justify-between gap-2",
                  currentLineHeight === preset.value && "bg-accent-primary/15 text-accent-primary",
                )}
              >
                <span className="text-[13px] font-medium leading-tight">{t(`editorToolbar.lineHeights.${preset.key}`)}</span>
                <span className="text-[10px] text-tx-tertiary">{Number(preset.value).toFixed(1)}</span>
              </button>
            ))}
          </div>
          <div className="border-t border-app-border my-2" />
          <button
            type="button"
            onClick={clear}
            className="w-full px-2 py-1 text-xs rounded text-tx-secondary hover:bg-app-hover flex items-center gap-1"
          >
            <Eraser size={12} />
            {t("editorToolbar.clearLineHeight")}
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}
