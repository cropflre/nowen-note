import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, ImageOff, LayoutTemplate, Loader2, Trash2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { confirm } from "@/components/ui/confirm";
import { createTemplateData, DIAGRAM_TEMPLATES, type DiagramTemplate } from "@/lib/diagramTemplates";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";
import { cn } from "@/lib/utils";
import type { MindMapData, MindMapListItem } from "@/types";
import DiagramThumbnail from "./DiagramThumbnail";

const CATEGORIES = ["mindmap", "flowchart", "custom"] as const;
type Category = typeof CATEGORIES[number];

function TemplateCard({ name, description, thumbnail, busy, disabled, onUse, action, ...data }: {
  name: string;
  description: string;
  thumbnail: ReactNode;
  busy: boolean;
  disabled: boolean;
  onUse: () => void;
  action?: ReactNode;
  "data-diagram-template": string;
}) {
  return (
    <div className="group relative overflow-hidden rounded-2xl border border-app-border bg-app-elevated transition-colors hover:border-accent-primary/50 motion-safe:transition-all motion-safe:hover:-translate-y-0.5 hover:shadow-sm">
      <button
        type="button"
        {...data}
        disabled={disabled}
        onClick={onUse}
        className="block w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-primary disabled:cursor-default"
      >
        <span className="relative flex h-28 items-center justify-center border-b border-app-border/60 bg-app-bg/70 p-2 [background-image:radial-gradient(circle,var(--mm-canvas-dot)_1px,transparent_1px)] [background-size:14px_14px]">
          <span aria-hidden="true" className="absolute right-2 top-2 rounded-full bg-accent-primary p-1 text-white opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 motion-safe:transition-all motion-safe:group-hover:rotate-12">
            <ArrowUpRight size={14} />
          </span>
          {busy ? <Loader2 size={20} className="animate-spin text-accent-primary" /> : thumbnail}
        </span>
        <span className="block px-3 py-2">
          <span className={cn("block truncate text-sm font-medium text-tx-primary", action && "pr-8")}>{name}</span>
          <span className={cn("mt-0.5 block truncate text-xs text-tx-tertiary", action && "pr-8")}>{description}</span>
        </span>
      </button>
      {action}
    </div>
  );
}

/** 新建脑图或流程图时的模板库：手机全屏，桌面居中弹窗。 */
export default function DiagramTemplateGallery({ isMobile, savedTemplates, loadData, canDelete, onUse, onUseSaved, onDelete, onClose }: {
  isMobile: boolean;
  savedTemplates: MindMapListItem[];
  loadData: (id: string) => Promise<MindMapData | null>;
  canDelete: (template: MindMapListItem) => boolean;
  onUse: (template: DiagramTemplate) => Promise<void>;
  onUseSaved: (template: MindMapListItem) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [category, setCategory] = useState<Category>("mindmap");
  const [busyId, setBusyId] = useState<string | null>(null);
  /** null 表示读取失败。 */
  const [savedData, setSavedData] = useState<Record<string, MindMapData | null>>({});
  const dialogRef = useRef<HTMLElement>(null);
  /** 删除确认框打开时，Escape 和返回键不能连模板库一起关掉。 */
  const confirmingRef = useRef(false);
  const requestCloseRef = useRef(() => {});
  requestCloseRef.current = () => { if (!busyId && !confirmingRef.current) onClose(); };

  const builtIn = useMemo(() => DIAGRAM_TEMPLATES.map((template) => ({ template, data: createTemplateData(template, t) })), [t]);

  useEffect(() => {
    dialogRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") requestCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  useEffect(() => registerMobileBackHandler("modal", () => { requestCloseRef.current(); }), []);

  // 逐张读取预览，不和用户点开的新图抢连接。
  useEffect(() => {
    if (category !== "custom") return;
    let cancelled = false;
    void (async () => {
      for (const { id } of savedTemplates) {
        const data = await loadData(id);
        if (cancelled) return;
        setSavedData((current) => ({ ...current, [id]: data }));
      }
    })();
    return () => { cancelled = true; };
  }, [category, loadData, savedTemplates]);

  const run = async (id: string, action: () => Promise<void>) => {
    if (busyId) return;
    setBusyId(id);
    try {
      await action();
    } finally {
      setBusyId(null);
    }
  };

  const remove = async ({ id, title }: MindMapListItem) => {
    confirmingRef.current = true;
    const accepted = await confirm({
      title: t("diagram.templates.deleteTitle"),
      description: t("diagram.templates.deleteDescription", { title }),
      confirmText: t("diagram.templates.deleteConfirm"),
      danger: true,
    });
    confirmingRef.current = false;
    if (accepted) await run(id, () => onDelete(id));
  };

  const grid = "grid grid-cols-2 gap-3 md:grid-cols-3";

  return (
    <div
      className={cn("fixed inset-0 z-[90] flex items-center justify-center bg-black/40", !isMobile && "p-6")}
      onClick={(event) => { if (event.target === event.currentTarget) requestCloseRef.current(); }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("mindMap.chooseTemplate")}
        tabIndex={-1}
        data-diagram-template-gallery="true"
        className={cn(
          "flex w-full flex-col overflow-hidden bg-app-surface outline-none",
          isMobile ? "h-full" : "h-[600px] max-h-full max-w-3xl rounded-2xl border border-app-border shadow-2xl",
        )}
        style={isMobile ? { paddingTop: "var(--safe-area-top, 0px)" } : undefined}
      >
        <header className="flex shrink-0 items-center px-4 pt-3">
          <LayoutTemplate size={26} className="mr-2 -rotate-6 rounded-lg bg-accent-primary/10 p-1 text-accent-primary" aria-hidden="true" />
          <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-tx-primary">{t("mindMap.chooseTemplate")}</h2>
          <button
            type="button"
            aria-label={t("diagram.close")}
            title={t("diagram.close")}
            disabled={busyId !== null}
            onClick={onClose}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-tx-secondary hover:bg-app-hover disabled:opacity-40 md:h-8 md:w-8"
          >
            <X size={18} />
          </button>
        </header>
        <div role="tablist" aria-label={t("mindMap.chooseTemplate")} className="flex shrink-0 border-b border-app-border px-4">
          {CATEGORIES.map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={category === value}
              data-diagram-template-category={value}
              onClick={() => setCategory(value)}
              className={cn(
                "-mb-px mr-5 border-b-2 px-0.5 py-2.5 text-sm font-medium transition-colors",
                category === value ? "border-accent-primary text-accent-primary" : "border-transparent text-tx-secondary hover:text-tx-primary",
              )}
            >
              {t(`diagram.templates.categories.${value}`)}
              {value === "custom" && savedTemplates.length > 0 && (
                <span className="ml-1.5 text-xs tabular-nums text-tx-tertiary">{savedTemplates.length}</span>
              )}
            </button>
          ))}
        </div>
        <div
          role="tabpanel"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4"
          style={isMobile ? { paddingBottom: "calc(var(--safe-area-bottom, 0px) + 16px)" } : undefined}
        >
          {category !== "custom" ? (
            <div className={grid}>
              {builtIn.filter(({ template }) => template.category === category).map(({ template, data }) => (
                <TemplateCard
                  key={template.id}
                  data-diagram-template={template.id}
                  name={t(template.nameKey)}
                  description={t(template.descriptionKey)}
                  thumbnail={<DiagramThumbnail data={data} />}
                  busy={busyId === template.id}
                  disabled={busyId !== null}
                  onUse={() => void run(template.id, () => onUse(template))}
                />
              ))}
            </div>
          ) : savedTemplates.length === 0 ? (
            <div className="flex h-full min-h-52 flex-col items-center justify-center px-6 text-center">
              <LayoutTemplate size={28} className="mb-3 text-tx-tertiary" aria-hidden="true" />
              <p className="text-sm font-medium text-tx-secondary">{t("diagram.templates.empty")}</p>
              <p className="mt-1.5 max-w-sm text-xs leading-5 text-tx-tertiary">{t("diagram.templates.emptyHint")}</p>
            </div>
          ) : (
            <>
              <p className="mb-3 text-xs leading-5 text-tx-tertiary">{t("diagram.templates.manageHint")}</p>
              <div className={grid}>
                {savedTemplates.map((template) => {
                  const data = savedData[template.id];
                  return (
                    <TemplateCard
                      key={template.id}
                      data-diagram-template={template.id}
                      name={template.title}
                      description={t(`diagram.templates.categories.${template.kind === "flowchart" ? "flowchart" : "mindmap"}`)}
                      thumbnail={data
                        ? <DiagramThumbnail data={data} />
                        : data === null
                          ? <ImageOff size={20} className="text-tx-tertiary" aria-label={t("diagram.templates.previewFailed")} />
                          : <Loader2 size={18} className="animate-spin text-tx-tertiary" />}
                      busy={busyId === template.id}
                      disabled={busyId !== null}
                      onUse={() => void run(template.id, () => onUseSaved(template))}
                      action={canDelete(template) && (
                        <button
                          type="button"
                          aria-label={t("diagram.templates.delete", { title: template.title })}
                          title={t("diagram.templates.delete", { title: template.title })}
                          disabled={busyId !== null}
                          onClick={() => void remove(template)}
                          className="absolute bottom-2 right-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-tx-tertiary transition-colors hover:bg-accent-danger/10 hover:text-accent-danger disabled:opacity-40"
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    />
                  );
                })}
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
