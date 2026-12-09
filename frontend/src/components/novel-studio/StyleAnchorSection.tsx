import React, { useState } from "react";
import { Feather, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { confirm } from "@/components/ui/confirm";
import { countWords, type NovelStyleAnchor } from "@/lib/novelEngine";
import { novelStudioApi, type NovelProjectDetail } from "@/lib/novelStudioApi";
import { useNovelStudio } from "./novelStudioContext";
import { EmptyHint, Field, FormActions, inputClass, ItemCard, MiniButton } from "./novelStudioUi";

const MAX_ANCHORS = 2;

function AnchorForm({ anchor, onDone }: { anchor: NovelStyleAnchor | null; onDone: () => void }) {
  const { t } = useTranslation();
  const { project } = useNovelStudio();
  const [title, setTitle] = useState(anchor ? anchor.title : "");
  const [notes, setNotes] = useState(anchor ? anchor.notes : "");
  const [content, setContent] = useState(anchor ? anchor.content : "");
  const [saving, setSaving] = useState(false);
  const incomplete = !title.trim() || !content.trim();

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (incomplete || saving) return;
    setSaving(true);
    const saved = await project.run((id) =>
      novelStudioApi.saveItem(id, "style-anchors", anchor && anchor.id, { title: title.trim(), notes, content }));
    setSaving(false);
    if (saved) onDone();
  };
  const remove = async () => {
    if (!anchor) return;
    const confirmed = await confirm({
      title: t("novelStudio.anchor.removeTitle", { title: anchor.title }),
      confirmText: t("novelStudio.remove"),
      danger: true,
    });
    if (confirmed) await project.run((id) => novelStudioApi.removeItem(id, "style-anchors", anchor.id));
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3 px-3 pb-3 pt-2">
      <Field label={t("novelStudio.anchor.title")}>
        <input className={inputClass} value={title} maxLength={80} required autoFocus={!anchor} placeholder={t("novelStudio.anchor.titlePlaceholder")} onChange={(event) => setTitle(event.target.value)} />
      </Field>
      <Field label={t("novelStudio.anchor.content")} hint={t("novelStudio.anchor.contentHint", { count: countWords(content) })}>
        <textarea className={inputClass} value={content} rows={9} maxLength={3000} required onChange={(event) => setContent(event.target.value)} />
      </Field>
      <Field label={t("novelStudio.anchor.notes")}>
        <textarea className={inputClass} value={notes} rows={2} maxLength={1000} placeholder={t("novelStudio.anchor.notesPlaceholder")} onChange={(event) => setNotes(event.target.value)} />
      </Field>
      <FormActions saving={saving} disabled={incomplete} onCancel={onDone} onRemove={anchor ? () => void remove() : undefined} />
    </form>
  );
}

export default function StyleAnchorSection({ detail }: { detail: NovelProjectDetail }) {
  const { t } = useTranslation();
  const [adding, setAdding] = useState(false);
  const { canEdit } = detail.project;
  return (
    <div className="space-y-2">
      <p className="px-1 text-xs leading-5 text-tx-tertiary">{t("novelStudio.anchor.intro")}</p>
      {detail.styleAnchors.map((anchor) => (
        <ItemCard
          key={anchor.id}
          label={t("novelStudio.anchor.editLabel", { title: anchor.title })}
          canEdit={canEdit}
          summary={(
            <>
              <span className="flex items-baseline gap-2">
                <span className="truncate text-[13px] font-medium text-tx-primary">{anchor.title}</span>
                <span className="shrink-0 text-[11px] tabular-nums text-tx-tertiary">{t("novelStudio.lint.chars", { count: countWords(anchor.content) })}</span>
              </span>
              {anchor.notes && <span className="line-clamp-1 text-xs leading-5 text-tx-secondary">{anchor.notes}</span>}
              <span className="line-clamp-3 text-xs leading-5 text-tx-tertiary">{anchor.content}</span>
            </>
          )}
        >
          {(close) => <AnchorForm anchor={anchor} onDone={close} />}
        </ItemCard>
      ))}
      {adding && (
        <div className="rounded-2xl bg-app-hover/45">
          <AnchorForm anchor={null} onDone={() => setAdding(false)} />
        </div>
      )}
      {detail.styleAnchors.length === 0 && !adding && (
        <EmptyHint icon={<Feather size={20} />}>{t("novelStudio.anchor.empty")}</EmptyHint>
      )}
      {canEdit && !adding && detail.styleAnchors.length < MAX_ANCHORS && (
        <MiniButton tone="primary" className="w-full" onClick={() => setAdding(true)}>
          <Plus size={12} />
          {t("novelStudio.anchor.add")}
        </MiniButton>
      )}
    </div>
  );
}
