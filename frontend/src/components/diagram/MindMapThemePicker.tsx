import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import { branchColor, MIND_MAP_THEMES, type MindMapTheme } from "@/lib/diagram/mindMapThemes";
import DiagramPopover from "./DiagramPopover";

export default function MindMapThemePicker({ anchor, isMobile, current, onPreview, onPick, onClose }: {
  anchor: HTMLElement;
  isMobile: boolean;
  current: MindMapTheme;
  onPreview: (theme?: MindMapTheme) => void;
  onPick: (theme: MindMapTheme) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <DiagramPopover anchor={anchor} title={t("mindMap.themes")} width={366} isMobile={isMobile} onClose={onClose}>
      <div className="grid grid-cols-3 gap-2 p-3">
        {MIND_MAP_THEMES.map(theme => (
          <button key={theme.name} type="button" data-mm-choice={theme.name}
            aria-pressed={theme === current}
            className="mm-theme-card relative flex min-w-0 flex-col items-center gap-1 rounded-xl border px-1 py-2 text-xs font-medium text-tx-primary"
            onPointerEnter={event => { if (event.pointerType === "mouse") onPreview(theme); }}
            onPointerLeave={() => onPreview()}
            onFocus={() => onPreview(theme)}
            onBlur={() => onPreview()}
            onClick={() => onPick(theme)}>
            <svg viewBox="0 0 86 40" className="h-10 w-full" aria-hidden="true">
              {[5, 20, 35].map((y, index) => (
                <g key={y} color={branchColor(theme, index + 1)}>
                  <path d={`M31 20 C44 20 39 ${y} 54 ${y}`} fill="none" stroke="currentColor" strokeWidth="1.8" />
                  <rect x="52" y={y - 4} width={index === 1 ? 29 : 23} height="8" rx="4"
                    fill={theme.levels?.[index === 1 ? 1 : 2].bg ?? "currentColor"}
                    fillOpacity={theme.levels ? 1 : .3} stroke="currentColor" />
                </g>
              ))}
              <rect x="5" y="12" width="28" height="16" rx="8" fill={theme.root} />
              <path d="M14 19v.5m10-.5v.5M17 22q2 2 4 0" stroke="white" strokeWidth="1.6" strokeLinecap="round" fill="none" />
            </svg>
            <span className="max-w-full truncate">{t(`mindMap.theme${theme.name}`)}</span>
            {theme === current && <Check aria-hidden="true" size={15} strokeWidth={3}
              className="absolute right-1 top-1 rounded-full bg-accent-primary p-0.5 text-white" />}
          </button>
        ))}
      </div>
    </DiagramPopover>
  );
}
