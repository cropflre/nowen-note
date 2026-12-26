import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Type, Eraser, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { FONT_SIZE_PRESETS } from "@/components/FontSizeExtension";
import { useTranslation } from "react-i18next";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";

/**
 * 字号选择器（轻量 Popover）
 * - 4 个预设档位 + 自定义 px 输入（8-96）
 * - "清除"：移除当前选区的 fontSize 属性
 * - 通过 onMouseDown preventDefault 防止编辑器 blur，保证 setMark 后选区还在
 */
interface FontSizePopoverProps {
  editor: any;
  iconSize?: number;
  /** 仅用于气泡菜单，UI 紧凑一些 */
  compact?: boolean;
}
export function FontSizePopover({ editor, iconSize = 15, compact = false }: FontSizePopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const ref = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const currentSize: string | null = editor.getAttributes("textStyle")?.fontSize || null;

  // 打开时基于按钮位置计算弹层坐标（fixed 定位，避免被工具栏 overflow-x-auto 裁切）
  useEffect(() => {
    if (!open || !btnRef.current) return;
    const update = () => {
      const r = btnRef.current!.getBoundingClientRect();
      const POP_W = 176; // w-44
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

  // 点击外部关闭（同时考虑按钮和弹层两个区域）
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

  const apply = (size: string) => {
    if (!size) return;
    editor.chain().focus().setFontSize(size).run();
    setOpen(false);
  };
  const clear = () => {
    editor.chain().focus().unsetFontSize().run();
    setOpen(false);
  };
  const applyCustom = () => {
    const raw = custom.trim();
    if (!raw) return;
    // 用户只输了数字 → 默认 px
    const size = /^\d+(\.\d+)?$/.test(raw) ? `${raw}px` : raw;
    apply(size);
    setCustom("");
  };

  const btnSize = compact ? 14 : iconSize;
  return (
    <div ref={ref} className="relative" onMouseDown={(e) => e.preventDefault()}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={currentSize ? t("editorToolbar.fontSizeValue", { value: currentSize }) : t("editorToolbar.fontSize")}
        className={cn(
          "p-1.5 rounded-md transition-colors flex items-center gap-0.5",
          currentSize
            ? "bg-accent-primary/20 text-accent-primary"
            : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
        )}
      >
        <Type size={btnSize} />
        <ChevronDown size={10} className="opacity-60" />
      </button>
      {open && createPortal(
        <div
          ref={popRef}
          style={{ position: "fixed", top: pos.top, left: pos.left }}
          className="z-[100] w-52 p-2 rounded-lg shadow-lg bg-app-elevated border border-app-border"
          data-popover=""
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="text-[11px] text-tx-tertiary px-1 pb-1">{t("editorToolbar.presets")}</div>
          <div className="grid grid-cols-2 gap-1">
            {FONT_SIZE_PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => apply(p.value)}
                className={cn(
                  "px-2 py-1 rounded text-left hover:bg-app-hover flex items-baseline gap-1.5",
                  currentSize === p.value && "bg-accent-primary/15 text-accent-primary",
                )}
              >
                {/* 弹层内统一字号，避免 24px"超大"撑破布局；预览效果在编辑区呈现 */}
                <span className="text-[13px] font-medium leading-tight">{t(`editorToolbar.fontSizes.${p.key}`)}</span>
                <span className="text-[10px] text-tx-tertiary">{p.value}</span>
              </button>
            ))}
          </div>
          <div className="text-[11px] text-tx-tertiary px-1 pt-2 pb-1">{t("editorToolbar.custom")}</div>
          <div className="flex gap-1">
            <input
              type="text"
              inputMode="numeric"
              placeholder={t("editorToolbar.sizePlaceholder")}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyCustom();
                }
              }}
              // 阻止冒泡到弹层根 div 的 onMouseDown preventDefault，
              // 否则浏览器认为 mousedown 默认行为被取消，input 不会获得 focus，
              // 表现为"输入框打不进字"。
              onMouseDown={(e) => e.stopPropagation()}
              className="flex-1 px-2 py-1 text-xs rounded border border-app-border bg-app-surface focus:outline-none focus:ring-1 focus:ring-accent-primary"
            />
            <button
              type="button"
              onClick={applyCustom}
              className="px-2 py-1 text-xs rounded bg-accent-primary text-white hover:opacity-90"
            >
              <Check size={12} />
            </button>
          </div>
          <div className="border-t border-app-border my-2" />
          <button
            type="button"
            onClick={clear}
            className="w-full px-2 py-1 text-xs rounded text-tx-secondary hover:bg-app-hover flex items-center gap-1"
          >
            <Eraser size={12} />
            {t("editorToolbar.clearSize")}
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}
