import React, { useState, useEffect, useCallback, useMemo } from "react";
import { motion } from "framer-motion";
import {
  BookmarkPlus,
  Check,
  Dumbbell,
  FileText,
  Loader2,
  Sparkles,
  Trash2,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import { TaskEmptyState } from "./TaskEmptyState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { TaskTemplate, TaskProject } from "@/types";
import { useOverlayEscape } from "@/hooks/useOverlayEscape";
import {
  applyBuiltinTaskTemplate,
  buildBuiltinTaskTemplates,
  type BuiltinTaskTemplate,
} from "./taskPresetTemplates";
import { formatLocalDateKey } from "./taskTimePlanning";

interface TaskTemplatePickerProps {
  projects: TaskProject[];
  onClose: () => void;
  onApplied: () => void;
}

export function TaskTemplatePicker({ projects, onClose, onApplied }: TaskTemplatePickerProps) {
  const { t, i18n } = useTranslation();
  const displayLocale = i18n.resolvedLanguage || i18n.language || "";
  const isZh = displayLocale.toLowerCase().startsWith("zh");

  const builtinTemplates = useMemo(() => buildBuiltinTaskTemplates(isZh), [isZh]);
  const [templates, setTemplates] = useState<TaskTemplate[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string>("");
  const [baseDate, setBaseDate] = useState<string>(() => formatLocalDateKey());
  const [isApplying, setIsApplying] = useState(false);
  const [isSavingBuiltin, setIsSavingBuiltin] = useState(false);

  const loadTemplates = useCallback(async () => {
    try {
      const data = await api.getTaskTemplates();
      setTemplates(data);
    } catch (err) {
      console.error("Failed to load templates:", err);
      toast.error(t("tasks.templates.failed"));
    } finally {
      setIsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const selectedBuiltin: BuiltinTaskTemplate | undefined = builtinTemplates.find(
    (tpl) => tpl.id === selectedId,
  );
  const selectedCustom: TaskTemplate | undefined = templates.find((tpl) => tpl.id === selectedId);
  const selectedTemplate = selectedBuiltin ?? selectedCustom;

  const handleDelete = async (id: string) => {
    try {
      await api.deleteTaskTemplate(id);
      setTemplates((prev) => prev.filter((item) => item.id !== id));
      if (selectedId === id) setSelectedId(null);
    } catch (err) {
      console.error("Failed to delete template:", err);
      toast.error(t("tasks.templates.failed"));
    }
  };

  const handleSaveBuiltinToMine = async (builtin: BuiltinTaskTemplate) => {
    if (isSavingBuiltin || isApplying) return;
    setIsSavingBuiltin(true);
    try {
      const created = await api.createTaskTemplate({
        name: builtin.name,
        description: builtin.description,
        icon: builtin.icon,
        color: builtin.color,
        items: builtin.items,
      });
      setTemplates((prev) => [created, ...prev]);
      setSelectedId(created.id);
      toast.success(t("tasks.templates.created"));
    } catch (err) {
      console.error("Failed to save built-in template:", err);
      toast.error(t("tasks.templates.failed"));
    } finally {
      setIsSavingBuiltin(false);
    }
  };

  const handleApply = async () => {
    if (!selectedId) return;
    setIsApplying(true);
    try {
      if (selectedBuiltin) {
        await applyBuiltinTaskTemplate(
          selectedBuiltin,
          {
            projectId: projectId || null,
            baseDate: baseDate || null,
          },
          (data) => api.createTask(data),
        );
      } else {
        await api.applyTaskTemplate(selectedId, {
          projectId: projectId || null,
          baseDate: baseDate || null,
        });
      }
      onApplied();
    } catch (err) {
      console.error("Failed to apply template:", err);
      toast.error(t("tasks.templates.failed"));
    } finally {
      setIsApplying(false);
    }
  };

  const renderBuiltinIcon = (tpl: BuiltinTaskTemplate) => {
    if (tpl.category === "fitness") {
      return <Dumbbell size={14} className="text-rose-500 shrink-0" />;
    }
    return <UtensilsCrossed size={14} className="text-cyan-500 shrink-0" />;
  };

  const panelRef = useOverlayEscape<HTMLDivElement>(true, () => {
    if (!isApplying && !isSavingBuiltin) onClose();
  });

  return (
    <motion.div
      className="fixed inset-0 z-[10000] flex items-center justify-center px-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isApplying && !isSavingBuiltin) onClose();
      }}
    >
      <div className="absolute inset-0 bg-black/50 backdrop-blur-[2px]" />
      <motion.div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        initial={{ scale: 0.95, opacity: 0, y: 10 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.97, opacity: 0, y: 4 }}
        transition={{ duration: 0.16, ease: "easeOut" }}
        className="relative z-10 w-full max-w-lg rounded-xl border border-app-border bg-app-surface shadow-xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-app-border">
          <h3 className="text-base font-semibold text-tx-primary">{t("tasks.templates.title")}</h3>
          <button
            type="button"
            disabled={isApplying || isSavingBuiltin}
            onClick={onClose}
            className="p-1 rounded-md text-tx-tertiary hover:text-tx-primary hover:bg-app-hover transition-colors disabled:opacity-50"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 max-h-[65vh] overflow-y-auto">
          {/* Built-in Scene Presets */}
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-tx-secondary">
              <Sparkles size={13} className="text-accent-primary" />
              <span>{t("tasks.templates.builtinSection")}</span>
            </div>
            <div className="space-y-2">
              {builtinTemplates.map((tpl) => (
                <div
                  key={tpl.id}
                  data-template-id={tpl.id}
                  onClick={() => setSelectedId(tpl.id)}
                  className={cn(
                    "flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-colors",
                    selectedId === tpl.id
                      ? "border-accent-primary bg-accent-primary/5"
                      : "border-app-border hover:bg-app-hover",
                  )}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      {renderBuiltinIcon(tpl)}
                      <span className="text-sm font-medium text-tx-primary truncate">{tpl.name}</span>
                      <span className="rounded-full bg-app-hover px-1.5 py-0.5 text-[10px] text-tx-tertiary shrink-0">
                        {t("tasks.templates.builtinBadge")}
                      </span>
                      <span className="text-xs text-tx-tertiary shrink-0">
                        {t("tasks.templates.itemCount", { count: tpl.items.length })}
                      </span>
                    </div>
                    {tpl.description && (
                      <p className="text-xs text-tx-tertiary mt-1 line-clamp-2">{tpl.description}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* User Saved Templates */}
          <div className="space-y-2 pt-2 border-t border-app-border">
            <div className="flex items-center gap-1.5 text-xs font-medium text-tx-secondary">
              <FileText size={13} className="text-tx-tertiary" />
              <span>{t("tasks.templates.mySection")}</span>
            </div>
            {isLoading ? (
              <div className="flex items-center justify-center py-6">
                <Loader2 size={18} className="animate-spin text-tx-tertiary" />
              </div>
            ) : templates.length === 0 ? (
              <TaskEmptyState type="no-templates" compact />
            ) : (
              <div className="space-y-2">
                {templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    data-template-id={tpl.id}
                    onClick={() => setSelectedId(tpl.id)}
                    className={cn(
                      "flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-colors",
                      selectedId === tpl.id
                        ? "border-accent-primary bg-accent-primary/5"
                        : "border-app-border hover:bg-app-hover",
                    )}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <FileText size={14} className="text-tx-tertiary shrink-0" />
                        <span className="text-sm font-medium text-tx-primary truncate">{tpl.name}</span>
                        <span className="text-xs text-tx-tertiary shrink-0">
                          {t("tasks.templates.itemCount", { count: tpl.items.length })}
                        </span>
                      </div>
                      {tpl.description && (
                        <p className="text-xs text-tx-tertiary mt-1 truncate">{tpl.description}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDelete(tpl.id);
                      }}
                      className="p-1.5 rounded-md text-tx-tertiary hover:text-red-500 hover:bg-red-500/10 transition-colors shrink-0"
                      title={t("tasks.templates.deleteConfirm")}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Preview & Options */}
          {selectedTemplate && (
            <div className="space-y-3 pt-3 border-t border-app-border">
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-tx-secondary">
                  {t("tasks.templates.previewTitle")}
                </div>
                <div className="max-h-36 overflow-y-auto rounded-lg border border-app-border/80 bg-app-bg/60 p-2.5 space-y-1">
                  {selectedTemplate.items.map((item, index) => (
                    <div
                      key={`${item.title}-${index}`}
                      className={cn(
                        "flex items-center justify-between gap-2 text-xs",
                        item.parentIndex != null ? "pl-3 text-tx-secondary" : "font-medium text-tx-primary",
                      )}
                    >
                      <span className="truncate">
                        {item.parentIndex != null ? "└ " : ""}
                        {item.title}
                      </span>
                      {typeof item.relativeDueDays === "number" && (
                        <span className="shrink-0 font-mono text-[10px] text-tx-tertiary">
                          {item.relativeDueDays === 0
                            ? "D0"
                            : item.relativeDueDays > 0
                              ? `D+${item.relativeDueDays}`
                              : `D${item.relativeDueDays}`}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-tx-secondary mb-1">
                    {t("tasks.templates.selectProject")}
                  </label>
                  <select
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    className="w-full h-9 rounded-md border border-app-border bg-app-surface px-3 text-sm text-tx-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent-primary"
                  >
                    <option value="">{t("tasks.templates.selectProject")}</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.icon} {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-tx-secondary mb-1">
                    {t("tasks.templates.baseDate")}
                  </label>
                  <Input
                    type="date"
                    value={baseDate}
                    onChange={(e) => setBaseDate(e.target.value)}
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 px-5 py-3 bg-app-bg/40 border-t border-app-border">
          <div>
            {selectedBuiltin && (
              <Button
                variant="ghost"
                size="sm"
                disabled={isSavingBuiltin || isApplying}
                onClick={() => void handleSaveBuiltinToMine(selectedBuiltin)}
              >
                {isSavingBuiltin ? (
                  <Loader2 size={14} className="animate-spin mr-1" />
                ) : (
                  <BookmarkPlus size={14} className="mr-1" />
                )}
                {t("tasks.templates.saveToMine")}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={isApplying || isSavingBuiltin}
              onClick={onClose}
            >
              {t("common.cancel")}
            </Button>
            <Button
              size="sm"
              disabled={!selectedId || isApplying || isSavingBuiltin}
              onClick={() => void handleApply()}
            >
              {isApplying ? (
                <Loader2 size={14} className="animate-spin mr-1" />
              ) : (
                <Check size={14} className="mr-1" />
              )}
              {t("tasks.templates.use")}
            </Button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
