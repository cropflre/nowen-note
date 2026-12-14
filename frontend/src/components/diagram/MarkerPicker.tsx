import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { getMarkerInnerSvg, MINDMAP_MARKER_GROUPS, type MindMapMarker } from "@/lib/mindMapMarkers";

export function MarkerIcon({ marker, size }: { marker: MindMapMarker; size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="shrink-0"
      dangerouslySetInnerHTML={{ __html: getMarkerInnerSvg(marker) }}
    />
  );
}

/** 按分组排列的标记网格；点一次添加，再点取消。 */
export default function MarkerPicker({ value, isMobile, onToggle }: {
  value: string[] | undefined;
  isMobile: boolean;
  onToggle: (id: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 p-3">
      {MINDMAP_MARKER_GROUPS.map((group) => (
        <section key={group.id} aria-label={t(group.labelKey)}>
          <h4 className="mb-1 text-[11px] font-medium text-tx-tertiary">{t(group.labelKey)}</h4>
          <div className="flex flex-wrap">
            {group.markers.map((marker) => {
              const active = value?.includes(marker.id) ?? false;
              const label = t(marker.labelKey, {
                value: marker.labelValue,
                color: marker.labelColorKey ? t(marker.labelColorKey) : undefined,
              });
              return (
                <button
                  key={marker.id}
                  type="button"
                  data-marker-id={marker.id}
                  aria-pressed={active}
                  aria-label={label}
                  title={label}
                  onClick={() => onToggle(marker.id)}
                  className={cn(
                    "flex items-center justify-center rounded-lg transition-colors duration-150 ease-out hover:bg-app-hover",
                    isMobile ? "h-11 w-11" : "h-8 w-8",
                    active && "bg-app-active ring-1 ring-inset ring-accent-primary",
                  )}
                >
                  <MarkerIcon marker={marker} size={isMobile ? 22 : 18} />
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
