import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Editor } from "@tiptap/react";
import { Palette, Eraser, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatShortcutForCommand } from "@/lib/shortcutRegistry";
import { COLOR_PRESETS, HIGHLIGHT_PRESETS } from "@/components/FontSizeExtension";
import { useTranslation } from "react-i18next";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { rememberShortcutColor } from "./shortcutColors";

/**
 * 颜色 / 高亮选择器（双 Tab）
 * - 前景色：基于 TextStyle + Color 扩展（setColor / unsetColor）
 * - 背景色：基于 Highlight multicolor 扩展（setHighlight {color} / unsetHighlight）
 * - 12 色 swatch + <input type="color"> 自定义
 */

interface ColorPopoverProps {
  editor: Editor;
  iconSize?: number;
  compact?: boolean;
}
export function ColorPopover({ editor, iconSize = 15, compact = false }: ColorPopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"fg" | "bg">("fg");
  const ref = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const fgColor: string | null = editor.getAttributes("textStyle")?.color || null;
  const bgColor: string | null = editor.getAttributes("highlight")?.color || null;
  const isActive = !!fgColor || !!bgColor;

  // 打开时基于按钮位置计算弹层坐标（fixed 定位，绕过工具栏 overflow-x-auto 裁切）
  useEffect(() => {
    if (!open || !btnRef.current) return;
    const update = () => {
      const r = btnRef.current!.getBoundingClientRect();
      const POP_W = 224; // w-56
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
      const t = e.target as Node;
      if (ref.current?.contains(t)) return;
      if (popRef.current?.contains(t)) return;
      if ((t as Element)?.closest?.('[data-popover]')) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onInteract, true);
    return () => document.removeEventListener("mousedown", onInteract, true);
  }, [open]);

  const applyColor = (c: string) => {
    if (tab === "fg") {
      rememberShortcutColor("text", c);
      editor.chain().focus().setColor(c).run();
    } else {
      rememberShortcutColor("highlight", c);
      editor.chain().focus().setHighlight({ color: c }).run();
    }
  };
  const clearColor = () => {
    if (tab === "fg") editor.chain().focus().unsetColor().run();
    else editor.chain().focus().unsetHighlight().run();
  };

  const swatches = tab === "fg" ? COLOR_PRESETS : HIGHLIGHT_PRESETS;
  const current = tab === "fg" ? fgColor : bgColor;
  const btnSize = compact ? 14 : iconSize;

  return (
    <div ref={ref} className="relative" onMouseDown={(e) => e.preventDefault()}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={isActive ? t("editorToolbar.colorValue", { value: `${fgColor || ""} ${bgColor ? t("editorToolbar.bgColorValue", { value: bgColor }) : ""}`.trim() }) : t("editorToolbar.color")}
        className={cn(
          "p-1.5 rounded-md transition-colors flex items-center gap-0.5",
          isActive
            ? "bg-accent-primary/20 text-accent-primary"
            : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
        )}
      >
        <span className="relative inline-flex items-center">
          <Palette size={btnSize} />
          {/* 当前色提示横条 */}
          <span
            className="absolute -bottom-0.5 left-0 right-0 h-0.5 rounded-full"
            style={{ background: fgColor || "transparent" }}
          />
        </span>
        <ChevronDown size={10} className="opacity-60" />
      </button>
      {open && createPortal(
        <div
          ref={popRef}
          style={{ position: "fixed", top: pos.top, left: pos.left }}
          className="z-[100] w-56 p-2 rounded-lg shadow-lg bg-app-elevated border border-app-border"
          data-popover=""
          onMouseDown={(e) => e.preventDefault()}
        >
          {/* Tab */}
          <div className="flex gap-1 mb-2 p-0.5 rounded bg-app-surface">
            <button
              type="button"
              onClick={() => setTab("fg")}
              title={formatShortcutForCommand("text-color") ? `${t("editorToolbar.textColor")} (${formatShortcutForCommand("text-color")})` : t("editorToolbar.textColor")}
              className={cn(
                "flex-1 px-2 py-1 text-xs rounded transition-colors",
                tab === "fg" ? "bg-app-elevated shadow-sm" : "text-tx-tertiary hover:text-tx-primary",
              )}
            >
              {t("editorToolbar.textColor")}
            </button>
            <button
              type="button"
              onClick={() => setTab("bg")}
              title={formatShortcutForCommand("highlight") ? `${t("editorToolbar.background")} (${formatShortcutForCommand("highlight")})` : t("editorToolbar.background")}
              className={cn(
                "flex-1 px-2 py-1 text-xs rounded transition-colors",
                tab === "bg" ? "bg-app-elevated shadow-sm" : "text-tx-tertiary hover:text-tx-primary",
              )}
            >
              {t("editorToolbar.background")}
            </button>
          </div>
          {/* Swatches */}
          <div className="grid grid-cols-6 gap-1.5">
            {swatches.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => applyColor(c)}
                title={c}
                className={cn(
                  "w-7 h-7 rounded border transition-transform hover:scale-110",
                  current?.toLowerCase() === c.toLowerCase()
                    ? "border-accent-primary ring-2 ring-accent-primary/40"
                    : "border-app-border",
                )}
                style={{ background: c }}
              />
            ))}
          </div>
          {/* 自定义颜色 */}
          <div className="flex items-center gap-2 mt-2">
            <button
              type="button"
              onClick={() => { const el = document.querySelector<HTMLInputElement>('input[type="color"]'); el?.click(); }}
              className="flex items-center gap-1.5 px-2 py-1 text-xs rounded border border-app-border hover:bg-app-hover"
            >
              <input
                type="color"
                value={current || (tab === "fg" ? "#ef4444" : "#fef9c3")}
                onChange={(e) => applyColor(e.target.value)}
                className="sr-only"
              />
              <Palette size={12} className="text-tx-secondary" />
            </button>
            <button
              type="button"
              onClick={clearColor}
              className="ml-auto px-2 py-1 text-xs rounded text-tx-secondary hover:bg-app-hover flex items-center gap-1"
            >
              <Eraser size={12} />
              {t("editorToolbar.clear")}
            </button>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
