import React, { useMemo } from "react";
import { Copy, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { copyText } from "@/lib/clipboard";
import { packContext } from "@/lib/novelEngine";
import type { NovelProjectDetail } from "@/lib/novelStudioApi";
import { toast } from "@/lib/toast";
import { useNovelStudio } from "./novelStudioContext";
import { Chip, Disclosure, Field, inputClass, MiniButton } from "./novelStudioUi";
import { parseLimit } from "./wordList";

/** 勾选列表：value 为 null 表示全部带上，空数组表示一个不带 */
function PickList({
  label,
  items,
  value,
  onChange,
}: {
  label: string;
  items: ReadonlyArray<{ id: string; name: string }>;
  value: string[] | null;
  onChange: (value: string[] | null) => void;
}) {
  const { t } = useTranslation();
  if (items.length === 0) return null;
  const picked = value || items.map((item) => item.id);
  const toggle = (id: string) => {
    const next = picked.indexOf(id) >= 0 ? picked.filter((entry) => entry !== id) : picked.concat(id);
    onChange(items.every((item) => next.indexOf(item.id) >= 0) ? null : next);
  };
  return (
    <div role="group" aria-label={label} className="space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-tx-secondary">{label}</span>
        <MiniButton className="h-5 px-1.5 text-[11px]" onClick={() => onChange(value === null ? [] : null)}>
          {t(value === null ? "novelStudio.context.clear" : "novelStudio.context.selectAll")}
        </MiniButton>
      </div>
      <div className="flex max-h-32 flex-wrap gap-1 overflow-y-auto">
        {items.map((item) => (
          <Chip key={item.id} active={picked.indexOf(item.id) >= 0} onClick={() => toggle(item.id)}>
            <span className="truncate">{item.name}</span>
          </Chip>
        ))}
      </div>
    </div>
  );
}

/** 一键上下文拼装器：勾选本章要用的设定，复制给外部 AI 或直接带去写 */
export default function ContextSection({ detail }: { detail: NovelProjectDetail }) {
  const { t } = useTranslation();
  const { pack, setPack, packRequest, openTab } = useNovelStudio();
  const result = useMemo(() => packContext(detail, packRequest), [detail, packRequest]);
  const copy = async (text: string) => {
    if (await copyText(text)) toast.success(t("novelStudio.copied"));
    else toast.error(t("novelStudio.copyFailed"));
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-[88px_1fr] gap-2.5">
        <Field label={t("novelStudio.context.chapter")}>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={100000}
            className={inputClass}
            value={pack.chapterNumber ?? ""}
            onChange={(event) => setPack({ chapterNumber: parseLimit(event.target.value) })}
          />
        </Field>
        <Field label={t("novelStudio.context.pov")}>
          <select className={inputClass} value={pack.pov} onChange={(event) => setPack({ pov: event.target.value })}>
            <option value="">{t("novelStudio.context.povNone")}</option>
            {detail.characters.map((character) => <option key={character.id} value={character.id}>{character.name}</option>)}
          </select>
        </Field>
      </div>
      <Field label={t("novelStudio.context.intent")}>
        <textarea
          className={inputClass}
          rows={2}
          maxLength={4000}
          value={pack.intent}
          placeholder={t("novelStudio.context.intentPlaceholder")}
          onChange={(event) => setPack({ intent: event.target.value })}
        />
      </Field>
      <PickList
        label={t("novelStudio.context.characters")}
        items={detail.characters}
        value={pack.characters}
        onChange={(characters) => setPack({ characters })}
      />
      <PickList
        label={t("novelStudio.context.foreshadowings")}
        items={detail.foreshadowings.filter((item) => item.status !== "resolved").map((item) => ({ id: item.id, name: item.title }))}
        value={pack.foreshadowings}
        onChange={(foreshadowings) => setPack({ foreshadowings })}
      />
      <PickList
        label={t("novelStudio.context.styleAnchors")}
        items={detail.styleAnchors.map((item) => ({ id: item.id, name: item.title }))}
        value={pack.styleAnchors}
        onChange={(styleAnchors) => setPack({ styleAnchors })}
      />
      <Field label={t("novelStudio.context.extraBanned")}>
        <input
          className={inputClass}
          value={pack.extraBannedWords}
          placeholder={t("novelStudio.wordsHint")}
          onChange={(event) => setPack({ extraBannedWords: event.target.value })}
        />
      </Field>
      <Disclosure
        title={t("novelStudio.context.preview")}
        hint={t("novelStudio.context.tokens", { count: result.tokenEstimate })}
      >
        <p className="flex flex-wrap gap-x-2.5 text-[11px] leading-5 text-tx-tertiary">
          {result.sections.map((section) => <span key={section.key}>{section.title} {section.tokens}</span>)}
        </p>
        <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-app-bg/70 p-3 font-sans text-xs leading-5 text-tx-secondary">
          {result.markdown}
        </pre>
      </Disclosure>
      <div className="flex flex-wrap gap-1.5">
        <MiniButton tone="primary" className="flex-1" onClick={() => openTab("writer")}>
          <Sparkles size={12} />
          {t("novelStudio.context.toWriter")}
        </MiniButton>
        <MiniButton className="bg-app-hover/70" onClick={() => void copy(result.markdown)}>
          <Copy size={12} />
          {t("novelStudio.context.copyMarkdown")}
        </MiniButton>
        <MiniButton className="bg-app-hover/70" onClick={() => void copy(JSON.stringify(result.json, null, 2))}>JSON</MiniButton>
      </div>
    </div>
  );
}
