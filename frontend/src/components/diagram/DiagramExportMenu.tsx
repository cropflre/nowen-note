import { useState } from "react";
import { Download, FileImage, FileText, Image } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import DiagramPopover from "./DiagramPopover";

/** 流程图编辑器工具栏里的导出菜单。 */
export default function DiagramExportMenu({ isMobile, buttonClassName, onExportPng, onExportSvg, onExportMarkdown }: {
  isMobile: boolean;
  buttonClassName: string;
  onExportPng: () => void;
  onExportSvg: () => void;
  onExportMarkdown: () => void;
}) {
  const { t } = useTranslation();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const items = [
    { key: "png", label: t("mindMap.downloadPNG"), icon: <Image size={15} />, run: onExportPng },
    { key: "svg", label: t("mindMap.downloadSVG"), icon: <FileImage size={15} />, run: onExportSvg },
    { key: "markdown", label: t("diagram.flow.exportMermaid"), icon: <FileText size={15} />, run: onExportMarkdown },
  ];
  return (
    <>
      <button
        type="button"
        data-diagram-export="true"
        aria-label={t("diagram.flow.export")}
        aria-expanded={anchor !== null}
        title={t("diagram.flow.export")}
        className={buttonClassName}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
      >
        <Download size={16} />
      </button>
      {anchor && (
        <DiagramPopover anchor={anchor} title={t("diagram.flow.export")} isMobile={isMobile} width={240} onClose={() => setAnchor(null)}>
          <div className="p-1.5">
            {items.map(({ key, label, icon, run }) => (
              <button
                key={key}
                type="button"
                data-diagram-export-format={key}
                className={cn("flex w-full items-center rounded-md px-2.5 text-left text-tx-primary hover:bg-app-hover", isMobile ? "h-11 text-sm" : "h-8 text-xs")}
                onClick={() => { setAnchor(null); run(); }}
              >
                <span className="mr-2.5 flex text-tx-secondary">{icon}</span>
                {label}
              </button>
            ))}
          </div>
        </DiagramPopover>
      )}
    </>
  );
}
