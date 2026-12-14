import React, { useRef, useState } from "react";
import { saveAs } from "file-saver";
import {
  BellRing,
  BookMarked,
  ChevronDown,
  CloudOff,
  Download,
  FolderSymlink,
  Link2Off,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { choose, confirm } from "@/components/ui/confirm";
import { isAndroidNative, saveBlobToSystemFile } from "@/lib/nativeImageSave";
import { novelStudioApi, type NovelBundleFile } from "@/lib/novelStudioApi";
import { toast } from "@/lib/toast";
import { useNovelStudio } from "./novelStudioContext";
import { Menu, MenuItem, MiniButton } from "./novelStudioUi";
import ProjectDialog from "./ProjectDialog";
import { novelErrorMessage } from "./useNovelProject";

async function readBundle(file: File): Promise<NovelBundleFile | null> {
  try {
    const value: unknown = JSON.parse(await file.text());
    return value && typeof value === "object" && !Array.isArray(value) ? value as NovelBundleFile : null;
  } catch {
    return null;
  }
}

/** 顶部作品条：自动识别当前笔记所属的作品，也能手动切换、新建、导入导出。 */
export default function ProjectBar({ overdue }: { overdue: number }) {
  const { t } = useTranslation();
  const { note, project, openBible } = useNovelStudio();
  const { detail, projects, projectId } = project;
  const [dialog, setDialog] = useState<"create" | "edit" | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const importTarget = useRef<"new" | "current">("new");

  const guard = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast.error(novelErrorMessage(t, error));
    } finally {
      setBusy(false);
    }
  };

  const pickFile = (target: "new" | "current") => {
    importTarget.current = target;
    fileInput.current?.click();
  };

  const importFile = async (file: File) => {
    const bundle = await readBundle(file);
    if (!bundle) {
      toast.error(t("novelStudio.project.importInvalid"));
      return;
    }
    if (importTarget.current === "new" || !detail) {
      await guard(async () => {
        const created = await novelStudioApi.importAsNew({ bundle, workspaceId: note.workspaceId || null });
        project.adopt(created);
        toast.success(t("novelStudio.project.imported", { title: created.project.title }));
      });
      return;
    }
    const mode = await choose({
      title: t("novelStudio.project.importIntoTitle", { title: detail.project.title }),
      description: t("novelStudio.project.importIntoHint"),
      choices: [
        { value: "merge", label: t("novelStudio.project.importMerge") },
        { value: "replace", label: t("novelStudio.project.importReplace"), variant: "destructive" },
      ],
    });
    if (mode !== "merge" && mode !== "replace") return;
    if (await project.run((id) => novelStudioApi.importInto(id, bundle, mode))) {
      toast.success(t("novelStudio.project.imported", { title: detail.project.title }));
    }
  };

  const exportFile = () => guard(async () => {
    if (!detail) return;
    const bundle = await novelStudioApi.exportBundle(detail.project.id);
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const fileName = `${detail.project.title.replace(/[\\/:*?"<>|\s]+/g, "_")}.novel.json`;
    if (isAndroidNative()) await saveBlobToSystemFile({ blob, fileName, mimeType: "application/json" });
    else saveAs(blob, fileName);
  });

  const removeProject = async () => {
    if (!detail) return;
    const { title } = detail.project;
    const confirmed = await confirm({
      title: t("novelStudio.project.removeTitle", { title }),
      description: t("novelStudio.project.removeHint"),
      confirmText: t("novelStudio.project.remove"),
      danger: true,
    });
    if (confirmed && await project.remove()) toast.success(t("novelStudio.project.removed", { title }));
  };

  const bindNotebook = () => project.run((id) => novelStudioApi.update(id, { notebookId: note.notebookId, tagId: null }));
  const canBind = Boolean(detail && detail.project.canEdit && project.manual && detail.project.notebookId !== note.notebookId);
  const title = detail ? detail.project.title : projects.find((item) => item.id === projectId)?.title;
  // 只有这部作品读不出来时，仍然可以切到别的作品
  const directoryReady = !project.unavailable || projects.length > 0;

  return (
    <div className="shrink-0 px-3 pb-2">
      {directoryReady && (
        <div className="flex items-center gap-1">
          <Menu
            label={t("novelStudio.project.switch")}
            triggerClassName="flex h-8 max-w-full items-center gap-1.5 rounded-xl px-2 text-left transition-colors hover:bg-app-hover max-md:h-11"
            trigger={(
              <>
                {project.loading
                  ? <Loader2 size={14} className="shrink-0 animate-spin text-tx-tertiary" />
                  : <BookMarked size={14} className="shrink-0 text-tx-tertiary" />}
                <span className={title ? "truncate text-[13px] font-medium text-tx-primary" : "truncate text-[13px] text-tx-tertiary"}>
                  {title || t(project.loading ? "novelStudio.loading" : "novelStudio.project.none")}
                </span>
                <ChevronDown size={13} className="shrink-0 text-tx-tertiary" />
              </>
            )}
            className="left-0"
          >
            {(close) => (
              <>
                {projects.map((item) => (
                  <MenuItem
                    key={item.id}
                    checked={item.id === projectId}
                    hint={item.counts.overdue > 0 ? t("novelStudio.project.overdueShort", { count: item.counts.overdue }) : undefined}
                    onClick={() => { project.select(item.id); close(); }}
                  >
                    {item.title}
                  </MenuItem>
                ))}
                {projectId && (
                  <MenuItem checked={false} onClick={() => { project.select(null); close(); }}>
                    {t("novelStudio.project.detach")}
                  </MenuItem>
                )}
                {projects.length > 0 && <hr className="mx-2 my-1.5 border-app-border/70" />}
                <MenuItem icon={<Plus size={14} />} onClick={() => { setDialog("create"); close(); }}>
                  {t("novelStudio.project.create")}
                </MenuItem>
                <MenuItem icon={<Upload size={14} />} onClick={() => { pickFile("new"); close(); }}>
                  {t("novelStudio.project.importNew")}
                </MenuItem>
              </>
            )}
          </Menu>
          <span className="flex-1" />
          {busy && <Loader2 size={14} className="shrink-0 animate-spin text-tx-tertiary" />}
          {detail && detail.project.currentChapter !== null && (
            <span className="shrink-0 rounded-full bg-app-hover/70 px-2 py-0.5 text-[11px] tabular-nums text-tx-secondary">
              {t("novelStudio.project.progress", { chapter: detail.project.currentChapter })}
            </span>
          )}
          {!projectId && !project.loading && (
            <MiniButton tone="primary" onClick={() => setDialog("create")}>
              <Plus size={12} />
              {t("novelStudio.project.create")}
            </MiniButton>
          )}
          {detail && (
            <Menu
              label={t("novelStudio.project.actions")}
              triggerClassName="flex h-7 w-7 items-center justify-center rounded-lg text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary max-md:h-11 max-md:w-11"
              trigger={<MoreHorizontal size={15} />}
              className="right-0"
            >
              {(close) => (
                <>
                  {detail.project.canEdit && (
                    <MenuItem icon={<Pencil size={14} />} onClick={() => { setDialog("edit"); close(); }}>
                      {t("novelStudio.project.edit")}
                    </MenuItem>
                  )}
                  <MenuItem icon={<Download size={14} />} onClick={() => { void exportFile(); close(); }}>
                    {t("novelStudio.project.export")}
                  </MenuItem>
                  {detail.project.canEdit && (
                    <MenuItem icon={<Upload size={14} />} onClick={() => { pickFile("current"); close(); }}>
                      {t("novelStudio.project.importInto")}
                    </MenuItem>
                  )}
                  {detail.project.canDelete && (
                    <MenuItem icon={<Trash2 size={14} />} danger onClick={() => { void removeProject(); close(); }}>
                      {t("novelStudio.project.remove")}
                    </MenuItem>
                  )}
                </>
              )}
            </Menu>
          )}
        </div>
      )}
      {project.unavailable && (
        <div className="flex items-center gap-2 rounded-xl bg-app-hover/60 py-1 pl-3 pr-1.5 text-xs text-tx-secondary">
          <CloudOff size={14} className="shrink-0 text-tx-tertiary" />
          <span className="min-w-0 flex-1 leading-5">{t("novelStudio.project.unavailable")}</span>
          <MiniButton onClick={project.reload}>
            <RefreshCw size={12} />
            {t("novelStudio.retry")}
          </MiniButton>
        </div>
      )}
      {canBind && (
        <div className="mt-1 flex items-center gap-2 rounded-xl bg-app-hover/60 py-1 pl-3 pr-1.5 text-xs text-tx-secondary">
          <Link2Off size={13} className="shrink-0 text-tx-tertiary" />
          <span className="min-w-0 flex-1 leading-5">{t("novelStudio.project.manualHint")}</span>
          <MiniButton tone="primary" onClick={() => void bindNotebook()}>
            <FolderSymlink size={12} />
            {t("novelStudio.project.bindNotebook")}
          </MiniButton>
        </div>
      )}
      {overdue > 0 && (
        <button
          type="button"
          onClick={() => openBible("foreshadowings")}
          className="mt-1 flex min-h-8 w-full items-center gap-2 rounded-xl bg-amber-500/10 px-3 text-left text-xs text-amber-700 transition-colors hover:bg-amber-500/16 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/50 dark:text-amber-300 max-md:min-h-11"
        >
          <BellRing size={13} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t("novelStudio.project.overdue", { count: overdue })}</span>
          <span className="shrink-0 opacity-80">{t("novelStudio.project.overdueView")}</span>
        </button>
      )}
      <input
        ref={fileInput}
        type="file"
        accept=".json,application/json"
        className="hidden"
        aria-label={t("novelStudio.project.importNew")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void importFile(file);
        }}
      />
      {dialog && (
        <ProjectDialog project={dialog === "edit" ? detail : null} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}
