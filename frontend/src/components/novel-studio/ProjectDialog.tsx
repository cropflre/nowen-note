import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { novelStudioApi, type NovelProjectDetail, type NovelProjectInput } from "@/lib/novelStudioApi";
import { toast } from "@/lib/toast";
import { useApp } from "@/store/AppContext";
import { useNovelStudio } from "./novelStudioContext";
import { Chip, Dialog, Field, inputClass } from "./novelStudioUi";
import { novelErrorMessage } from "./useNovelProject";
import { parseLimit } from "./wordList";

interface BindingOption {
  key: string;
  label: string;
  notebookId: string | null;
  tagId: string | null;
}

/** 新建作品或修改书名、简介、进度与关联位置 */
export default function ProjectDialog({ project: editing, onClose }: { project: NovelProjectDetail | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { state } = useApp();
  const { note, project, chapter } = useNovelStudio();
  const current = editing ? editing.project : null;
  const [title, setTitle] = useState(current ? current.title : "");
  const [synopsis, setSynopsis] = useState(current ? current.synopsis : "");
  const [progress, setProgress] = useState(String((current ? current.currentChapter : chapter) ?? ""));
  const [saving, setSaving] = useState(false);

  const notebookName = (id: string) => state.notebooks.find((item) => item.id === id)?.name || t("novelStudio.project.notebook");
  const options: BindingOption[] = [
    {
      key: `notebook:${note.notebookId}`,
      label: t("novelStudio.project.bindToNotebook", { name: notebookName(note.notebookId) }),
      notebookId: note.notebookId,
      tagId: null,
    },
    ...(note.tags || []).map((tag) => ({
      key: `tag:${tag.id}`,
      label: t("novelStudio.project.bindToTag", { name: tag.name }),
      notebookId: null,
      tagId: tag.id,
    })),
    { key: "none", label: t("novelStudio.project.bindNone"), notebookId: null, tagId: null },
  ];
  const currentKey = !current
    ? ""
    : current.notebookId ? `notebook:${current.notebookId}` : current.tagId ? `tag:${current.tagId}` : "none";
  if (current && !options.some((option) => option.key === currentKey)) {
    // 这部作品关联在别处，默认原样保留
    options.unshift({
      key: currentKey,
      label: current.notebookId
        ? t("novelStudio.project.bindToNotebook", { name: notebookName(current.notebookId) })
        : t("novelStudio.project.bindKeep"),
      notebookId: current.notebookId,
      tagId: current.tagId,
    });
  }
  // 当前笔记本已经属于另一部作品时，新作品默认不抢
  const taken = project.projects.find((item) => item.notebookId === note.notebookId && item.id !== current?.id);
  const [binding, setBinding] = useState(currentKey || (taken ? "none" : options[0].key));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    // 弹窗经传送门渲染，别让提交事件继续冒泡到编辑器外层
    event.stopPropagation();
    if (!title.trim() || saving) return;
    const target = options.find((option) => option.key === binding) || options[options.length - 1];
    const input: Partial<NovelProjectInput> & { title: string } = {
      title: title.trim(),
      synopsis: synopsis.trim(),
      currentChapter: parseLimit(progress),
      notebookId: target.notebookId,
      tagId: target.tagId,
    };
    setSaving(true);
    if (current) {
      if (await project.run((id) => novelStudioApi.update(id, input))) onClose();
    } else {
      try {
        project.adopt(await novelStudioApi.create({ ...input, workspaceId: note.workspaceId || null }));
        onClose();
      } catch (error) {
        toast.error(novelErrorMessage(t, error));
      }
    }
    setSaving(false);
  };

  return (
    <Dialog
      open
      title={current ? t("novelStudio.project.edit") : t("novelStudio.project.create")}
      onClose={onClose}
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>{t("novelStudio.cancel")}</Button>
          <Button type="submit" form="novel-project-form" size="sm" disabled={!title.trim() || saving}>{t("novelStudio.save")}</Button>
        </>
      )}
    >
      <form id="novel-project-form" onSubmit={(event) => void submit(event)} className="space-y-4">
        <Field label={t("novelStudio.project.titleLabel")}>
          <input autoFocus className={inputClass} value={title} maxLength={120} required onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field label={t("novelStudio.project.synopsis")}>
          <textarea className={inputClass} rows={3} maxLength={4000} value={synopsis} placeholder={t("novelStudio.project.synopsisPlaceholder")} onChange={(event) => setSynopsis(event.target.value)} />
        </Field>
        <Field label={t("novelStudio.project.chapterLabel")} hint={t("novelStudio.project.chapterHint")}>
          <input type="number" inputMode="numeric" min={1} max={100000} className={inputClass} value={progress} onChange={(event) => setProgress(event.target.value)} />
        </Field>
        <fieldset className="space-y-1.5">
          <legend className="text-xs font-medium text-tx-secondary">{t("novelStudio.project.binding")}</legend>
          <div className="flex flex-wrap gap-1.5">
            {options.map((option) => (
              <Chip key={option.key} active={binding === option.key} onClick={() => setBinding(option.key)}>
                <span className="truncate">{option.label}</span>
              </Chip>
            ))}
          </div>
          <p className="text-[11px] leading-4 text-tx-tertiary">
            {taken ? t("novelStudio.project.bindTaken", { title: taken.title }) : t("novelStudio.project.bindingHint")}
          </p>
        </fieldset>
      </form>
    </Dialog>
  );
}
