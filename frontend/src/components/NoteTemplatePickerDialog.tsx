import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createPortal } from "react-dom";
import { ChevronRight, FileCode, FileText, LayoutTemplate, Loader2, Paperclip, RefreshCw, Trash2, X } from "lucide-react";

import { confirm } from "@/components/ui/confirm";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { noteTemplatesApi, type NoteTemplateSummary } from "@/lib/noteTemplatesApi";
import PluginNoteTemplatePickerSection from "@/components/PluginNoteTemplatePickerSection";
import "@/components/permission-dialog-playful.css";
import { cn } from "@/lib/utils";

export interface NoteTemplatePickerDialogProps {
  open: boolean;
  onClose: () => void;
  mode?: "create" | "manage";
  parentId?: string | null;
  workspaceId?: string | null;
  onCreate?: (templateId: string) => Promise<void>;
  onCreatePlugin?: (pluginId: string, templateId: string, values: Record<string, unknown>) => Promise<void>;
}

function errorMessage(error: unknown): string | undefined {
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") return error.message;
  return undefined;
}

function formatUpdatedAt(value: string, language: string): string {
  const time = new Date(value && value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
  if (!Number.isFinite(time.getTime())) return value;
  return new Intl.DateTimeFormat(language, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(time);
}

export default function NoteTemplatePickerDialog({
  open,
  onClose,
  mode = "create",
  parentId,
  workspaceId,
  onCreate,
  onCreatePlugin,
}: NoteTemplatePickerDialogProps) {
  const { t, i18n } = useTranslation();
  const [templates, setTemplates] = useState<NoteTemplateSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const loadVersion = useRef(0);

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    setError(null);
    setTemplates([]);
    try {
      const result = await noteTemplatesApi.list({ parentId, workspaceId });
      if (version !== loadVersion.current) return;
      setTemplates(result.templates);
    } catch (requestError: unknown) {
      if (version !== loadVersion.current) return;
      setError(errorMessage(requestError) || t("noteTemplatePicker.loadFailed"));
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [parentId, workspaceId, t]);

  useEffect(() => {
    if (!open) return;
    setCreatingId(null);
    void load();
    return () => { loadVersion.current += 1; };
  }, [load, open]);

  useEffect(() => {
    if (!open) return;
    const closeFromKeyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !creatingId && !deletingId) onClose();
    };
    window.addEventListener("keydown", closeFromKeyboard, true);
    return () => window.removeEventListener("keydown", closeFromKeyboard, true);
  }, [creatingId, deletingId, onClose, open]);
  useMobileBackClose(open, () => { if (!creatingId && !deletingId) onClose(); });

  if (!open || typeof document === "undefined") return null;

  const create = async (templateId: string) => {
    if (!onCreate || mode === "manage" || creatingId || deletingId) return;
    setCreatingId(templateId);
    setError(null);
    try {
      await onCreate(templateId);
      onClose();
    } catch (requestError: unknown) {
      setError(errorMessage(requestError) || t("noteTemplatePicker.createFailed"));
    } finally {
      setCreatingId(null);
    }
  };

  const remove = async (template: NoteTemplateSummary) => {
    if (!template.canDelete || creatingId || deletingId) return;
    const accepted = await confirm({
      title: t("noteTemplatePicker.deleteTitle"),
      description: t("noteTemplatePicker.deleteDescription", { name: template.name }),
      confirmText: t("noteTemplatePicker.delete"),
      danger: true,
    });
    if (!accepted) return;
    setDeletingId(template.id);
    setError(null);
    try {
      await noteTemplatesApi.remove(template.id, template.workspaceId);
      setTemplates((current) => current.filter((item) => item.id !== template.id));
    } catch (requestError: unknown) {
      setError(errorMessage(requestError) || t("noteTemplatePicker.deleteFailed"));
    } finally {
      setDeletingId(null);
    }
  };

  return createPortal(
    <div
      className="nowen-perm-backdrop fixed inset-0 z-[10000] flex items-end justify-center bg-black/50 backdrop-blur-[2px] sm:items-center sm:px-3 sm:py-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !creatingId && !deletingId) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="note-template-picker-title"
        className="nowen-perm-panel flex max-h-[min(86dvh,40rem)] w-full flex-col overflow-hidden rounded-t-3xl border border-app-border sm:max-h-[min(82vh,40rem)] sm:max-w-lg sm:rounded-3xl"
      >
        <header className="nowen-perm-header flex shrink-0 items-center gap-3 border-b border-app-border/75 px-5 py-4">
          <span className="nowen-perm-emblem flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-accent-primary/10 text-accent-primary">
            <LayoutTemplate size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 id="note-template-picker-title" className="text-base font-semibold text-tx-primary">{mode === "manage" ? t("noteTemplatePicker.manage") : t("noteTemplatePicker.create")}</h2>
              {templates.length > 0 && (
                <span key={templates.length} className="nowen-perm-badge rounded-full bg-accent-primary/10 px-1.5 font-mono text-[11px] tabular-nums text-accent-primary">{templates.length}</span>
              )}
            </div>
            <p className="mt-0.5 truncate text-xs text-tx-tertiary">{mode === "manage" ? t("noteTemplatePicker.manageDescription") : t("noteTemplatePicker.createDescription")}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={Boolean(creatingId || deletingId)}
            className="nowen-perm-close rounded-full p-1.5 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary disabled:opacity-40"
            aria-label={t("noteTemplatePicker.close")}
          >
            <X size={17} />
          </button>
        </header>

        {error && (
          <div className="mx-4 mt-3 flex shrink-0 items-center justify-between gap-3 rounded-2xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-500">
            <span>{error}</span>
            <button type="button" onClick={() => void load()} className="nowen-perm-pill shrink-0 rounded-full p-1 hover:bg-red-500/10" aria-label={t("noteTemplatePicker.reload")}>
              <RefreshCw size={14} />
            </button>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))] overscroll-contain sm:pb-4">
          {mode === "manage" && (
            <p className="mb-3 px-1 text-xs leading-5 text-tx-tertiary">
              {t("noteTemplatePicker.managementHelp")}
            </p>
          )}
          {loading ? (
            <div className="flex min-h-44 items-center justify-center gap-2 text-sm text-tx-tertiary">
              <Loader2 size={17} className="animate-spin text-accent-primary" />{t("noteTemplatePicker.loading")}
            </div>
          ) : error && templates.length === 0 ? null : templates.length === 0 ? (
            <div className="flex min-h-44 flex-col items-center justify-center px-6 py-4 text-center">
              <svg aria-hidden="true" width="110" height="58" viewBox="0 0 110 58" className="text-accent-primary">
                <ellipse cx="55" cy="52" rx="36" ry="3" fill="currentColor" opacity="0.08" />
                <g className="nowen-perm-scene-bob">
                  <rect x="30" y="16" width="38" height="28" rx="6" fill="currentColor" opacity="0.1" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 3" />
                  <rect x="42" y="10" width="38" height="28" rx="6" fill="currentColor" opacity="0.16" stroke="currentColor" strokeWidth="1.6" />
                  <path d="M50 19h22M50 25h15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.7" />
                </g>
                <path className="nowen-perm-scene-star" d="M90 10l1.4 3 3 1.4-3 1.4-1.4 3-1.4-3-3-1.4 3-1.4z" fill="currentColor" />
                <path className="nowen-perm-scene-star nowen-perm-scene-star--late" d="M18 18l1 2 2 1-2 1-1 2-1-2-2-1 2-1z" fill="currentColor" />
              </svg>
              <p className="mt-2 text-sm font-medium text-tx-primary">{t("noteTemplatePicker.empty")}</p>
              <p className="mt-1 text-xs leading-5 text-tx-tertiary">{t("noteTemplatePicker.emptyHint")}</p>
            </div>
          ) : (
            <div className="space-y-2">
              {templates.map((template, index) => {
                const isMarkdown = template.contentFormat === "markdown";
                const busy = creatingId === template.id || deletingId === template.id;
                const Icon = isMarkdown ? FileCode : FileText;
                const label = <>
                  <span className={cn(
                    "nowen-perm-tilt flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
                    isMarkdown ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400" : "bg-accent-primary/10 text-accent-primary",
                  )}>
                    {creatingId === template.id ? <Loader2 size={17} className="animate-spin" /> : <Icon size={17} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-tx-primary">{template.name}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-tx-tertiary">
                      <span className="rounded-full bg-app-hover px-1.5 py-px text-[10px]">{isMarkdown ? "Markdown" : t("noteTemplatePicker.richText")}</span>
                      <span className="tabular-nums">{t("noteTemplatePicker.updatedAt", { date: formatUpdatedAt(template.updatedAt, i18n.resolvedLanguage || i18n.language) })}</span>
                      {template.attachmentCount > 0 && (
                        <span className="inline-flex items-center gap-1 font-mono tabular-nums"><Paperclip size={11} />{template.attachmentCount}</span>
                      )}
                    </span>
                  </span>
                </>;
                return (
                  <div
                    key={template.id}
                    style={{ animationDelay: `${Math.min(index, 8) * 30}ms` }}
                    className={cn(
                      "nowen-perm-row nowen-perm-card group flex items-center gap-2 rounded-2xl border border-app-border bg-app-hover/25 p-2",
                      !creatingId && !deletingId && "hover:bg-app-hover/55",
                    )}
                  >
                    {mode === "manage" ? <div className="flex min-w-0 flex-1 items-center gap-3 p-1">{label}</div> : <button
                      type="button"
                      onClick={() => void create(template.id)}
                      disabled={Boolean(creatingId || deletingId)}
                      className="flex min-w-0 flex-1 items-center gap-3 rounded-xl p-1 text-left disabled:cursor-wait"
                    >
                      {label}
                      <ChevronRight size={15} className="nowen-perm-nudge shrink-0 text-tx-tertiary" />
                    </button>}
                    {template.canDelete && (
                      <button
                        type="button"
                        onClick={() => void remove(template)}
                        disabled={Boolean(creatingId || deletingId)}
                        className="shrink-0 rounded-full p-2 text-tx-tertiary transition-colors hover:bg-red-500/10 hover:text-red-500 disabled:opacity-40"
                        aria-label={t("noteTemplatePicker.deleteNamed", { name: template.name })}
                      >
                        {deletingId === template.id ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
                      </button>
                    )}
                    {busy && <span className="sr-only">{t("noteTemplatePicker.processing")}</span>}
                  </div>
                );
              })}
            </div>
          )}
          {mode === "create" && <PluginNoteTemplatePickerSection disabled={Boolean(creatingId || deletingId)} onCreate={onCreatePlugin} />}
        </div>
      </section>
    </div>,
    document.body,
  );
}
