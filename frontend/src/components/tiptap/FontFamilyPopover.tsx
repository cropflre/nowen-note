import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { FONT_FAMILY_PRESETS, buildCustomFontFamilyValue, formatFontFamilyDisplayName } from "@/components/FontSizeExtension";
import { useTranslation } from "react-i18next";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import {
  type EditorCustomFontItem,
  cachedEditorCustomFonts,
  ensureCustomFontFaceInjected,
  loadEditorCustomFonts,
} from "./customFonts";

interface FontFamilyPopoverProps {
  editor: any;
  /** 仅用于气泡菜单，UI 更紧凑 */
  compact?: boolean;
}
export function FontFamilyPopover({ editor, compact = false }: FontFamilyPopoverProps) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [customFonts, setCustomFonts] = useState<EditorCustomFontItem[]>(() => cachedEditorCustomFonts);
  const ref = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const isEnglish = !(i18n.resolvedLanguage || i18n.language || "zh").toLowerCase().startsWith("zh");
  const currentFamily: string | null = editor.getAttributes("textStyle")?.fontFamily || null;
  const formatPresetLabel = (preset: typeof FONT_FAMILY_PRESETS[number]) => t(`editorExtra.font_${preset.key}`, { defaultValue: isEnglish ? preset.labelEn : preset.label });
  const displayName = formatFontFamilyDisplayName(currentFamily, { isEnglish, customFonts, formatPresetLabel });

  useEffect(() => {
    if (!open) return;
    let active = true;
    void loadEditorCustomFonts().then((fonts) => {
      if (active) setCustomFonts(fonts);
    });
    return () => { active = false; };
  }, [open]);

  useEffect(() => {
    if (!open || !btnRef.current) return;
    const update = () => {
      const r = btnRef.current!.getBoundingClientRect();
      const POP_W = 224;
      const POP_EST_H = 300;
      let left = r.left;
      if (left + POP_W > window.innerWidth - 8) left = window.innerWidth - POP_W - 8;
      if (left < 8) left = 8;
      let top = r.bottom + 4;
      if (top + POP_EST_H > window.innerHeight - 8 && r.top > POP_EST_H + 12) {
        top = Math.max(8, r.top - POP_EST_H - 4);
      }
      setPos({ top, left });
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
      if ((target as Element)?.closest?.("[data-popover]")) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onInteract, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onInteract, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const apply = (fontFamily: string) => {
    if (!fontFamily) return;
    editor.chain().focus().setFontFamily(fontFamily).run();
    setOpen(false);
  };

  const clear = () => {
    editor.chain().focus().unsetFontFamily().run();
    setOpen(false);
  };

  const defaultLabel = t("editorToolbar.defaultFont", { defaultValue: isEnglish ? "Default font" : "默认字体" });
  const fontLabel = t("editorToolbar.fontFamily", { defaultValue: isEnglish ? "Font" : "字体" });
  const normalizedCurrent = (currentFamily || "").trim().toLowerCase();

  return (
    <div ref={ref} className="relative" onMouseDown={(e) => e.preventDefault()}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid={compact ? "bubble-font-family-btn" : "toolbar-font-family-btn"}
        title={displayName
          ? t("editorToolbar.fontFamilyValue", { value: displayName, defaultValue: `${fontLabel}: ${displayName}` })
          : fontLabel}
        className={cn(
          "rounded-md transition-colors flex items-center gap-0.5 text-xs font-medium",
          compact ? "px-1.5 py-1" : "px-2 py-1",
          currentFamily
            ? "bg-accent-primary/20 text-accent-primary"
            : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
        )}
      >
        <span
          className={cn("truncate", compact ? "max-w-[58px]" : "max-w-[78px]")}
          style={currentFamily ? { fontFamily: currentFamily } : undefined}
        >
          {displayName || fontLabel}
        </span>
        <ChevronDown size={10} className="opacity-60 shrink-0" />
      </button>
      {open && createPortal(
        <div
          ref={popRef}
          style={{ position: "fixed", top: pos.top, left: pos.left }}
          className="z-[100] w-56 max-h-72 overflow-y-auto p-1.5 rounded-lg shadow-lg bg-app-elevated border border-app-border"
          data-popover=""
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            onClick={clear}
            className={cn(
              "w-full px-2 py-1.5 rounded text-xs text-left flex items-center justify-between hover:bg-app-hover transition-colors",
              !currentFamily ? "bg-accent-primary/15 text-accent-primary font-medium" : "text-tx-secondary",
            )}
          >
            <span>{defaultLabel}</span>
            {!currentFamily && <Check size={13} className="shrink-0" />}
          </button>

          <div className="my-1 border-t border-app-border" />
          <div className="text-[11px] text-tx-tertiary px-2 pb-1">
            {t("editorToolbar.presets", { defaultValue: isEnglish ? "Presets" : "预设" })}
          </div>
          <div className="flex flex-col gap-0.5">
            {FONT_FAMILY_PRESETS.map((preset) => {
              const label = formatPresetLabel(preset);
              const isSelected = normalizedCurrent === preset.value.toLowerCase();
              return (
                <button
                  key={preset.key}
                  type="button"
                  onClick={() => apply(preset.value)}
                  className={cn(
                    "w-full px-2 py-1.5 rounded text-left text-[13px] flex items-center justify-between gap-2 hover:bg-app-hover transition-colors",
                    isSelected ? "bg-accent-primary/15 text-accent-primary font-medium" : "text-tx-primary",
                  )}
                >
                  <span className="truncate" style={{ fontFamily: preset.value }}>{label}</span>
                  {isSelected && <Check size={13} className="shrink-0" />}
                </button>
              );
            })}
          </div>

          {customFonts.length > 0 && (
            <>
              <div className="my-1 border-t border-app-border" />
              <div className="text-[11px] text-tx-tertiary px-2 pb-1">
                {t("editorToolbar.customFonts", { defaultValue: isEnglish ? "Uploaded fonts" : "已上传字体" })}
              </div>
              <div className="flex flex-col gap-0.5">
                {customFonts.map((font) => {
                  const familyValue = buildCustomFontFamilyValue(font.id);
                  const isSelected = normalizedCurrent === familyValue.toLowerCase();
                  return (
                    <button
                      key={font.id}
                      type="button"
                      onClick={() => {
                        ensureCustomFontFaceInjected(font.id);
                        apply(familyValue);
                      }}
                      className={cn(
                        "w-full px-2 py-1.5 rounded text-left text-[13px] flex items-center justify-between gap-2 hover:bg-app-hover transition-colors",
                        isSelected ? "bg-accent-primary/15 text-accent-primary font-medium" : "text-tx-primary",
                      )}
                    >
                      <span className="truncate" style={{ fontFamily: familyValue }}>{font.name}</span>
                      {isSelected && <Check size={13} className="shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
