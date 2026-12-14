import React, { useState } from "react";
import { Plus, UserRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import { confirm } from "@/components/ui/confirm";
import { CHARACTER_STATE_FIELDS, type NovelCharacter } from "@/lib/novelEngine";
import { novelStudioApi, type NovelCharacterInput, type NovelProjectDetail } from "@/lib/novelStudioApi";
import { useNovelStudio } from "./novelStudioContext";
import { EmptyHint, Field, FormActions, inputClass, ItemCard, MiniButton } from "./novelStudioUi";
import { parseLimit, splitPhrases, splitWords } from "./wordList";

const TEXT_FIELDS = ["goal", "flaw", "stressResponse"] as const;

function CharacterForm({ character, onDone }: { character: NovelCharacter | null; onDone: () => void }) {
  const { t } = useTranslation();
  const { project } = useNovelStudio();
  const [draft, setDraft] = useState(() => ({
    name: character ? character.name : "",
    aliases: character ? character.aliases.join("、") : "",
    goal: character ? character.goal : "",
    flaw: character ? character.flaw : "",
    stressResponse: character ? character.stressResponse : "",
    maxSentenceChars: String((character && character.maxSentenceChars) ?? ""),
    maxTurnChars: String((character && character.maxTurnChars) ?? ""),
    bannedWords: character ? character.bannedWords.join("、") : "",
    catchphrases: character ? character.catchphrases.join("\n") : "",
    injury: character ? character.state.injury : "",
    resources: character ? character.state.resources : "",
    location: character ? character.state.location : "",
    relations: character ? character.state.relations : "",
  }));
  const [saving, setSaving] = useState(false);
  const bind = (key: keyof typeof draft) => ({
    className: inputClass,
    value: draft[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft({ ...draft, [key]: event.target.value }),
  });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft.name.trim() || saving) return;
    const input: NovelCharacterInput = {
      name: draft.name.trim(),
      aliases: splitWords(draft.aliases),
      goal: draft.goal,
      flaw: draft.flaw,
      stressResponse: draft.stressResponse,
      maxSentenceChars: parseLimit(draft.maxSentenceChars),
      maxTurnChars: parseLimit(draft.maxTurnChars),
      bannedWords: splitWords(draft.bannedWords),
      catchphrases: splitPhrases(draft.catchphrases),
      state: { injury: draft.injury, resources: draft.resources, location: draft.location, relations: draft.relations },
    };
    setSaving(true);
    const saved = await project.run((id) => novelStudioApi.saveItem(id, "characters", character && character.id, input));
    setSaving(false);
    if (saved) onDone();
  };
  const remove = async () => {
    if (!character) return;
    const confirmed = await confirm({
      title: t("novelStudio.character.removeTitle", { name: character.name }),
      description: t("novelStudio.character.removeHint"),
      confirmText: t("novelStudio.remove"),
      danger: true,
    });
    if (confirmed) await project.run((id) => novelStudioApi.removeItem(id, "characters", character.id));
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3 px-3 pb-3 pt-2">
      <div className="grid grid-cols-2 gap-2.5">
        <Field label={t("novelStudio.character.name")}><input {...bind("name")} maxLength={60} required autoFocus={!character} /></Field>
        <Field label={t("novelStudio.character.aliases")}><input {...bind("aliases")} placeholder={t("novelStudio.wordsHint")} /></Field>
      </div>
      {TEXT_FIELDS.map((key) => (
        <Field key={key} label={t(`novelStudio.character.${key}`)}>
          <textarea {...bind(key)} rows={1} maxLength={2000} placeholder={t(`novelStudio.character.${key}Placeholder`)} />
        </Field>
      ))}
      <p className="pt-1 text-xs font-semibold text-tx-primary">{t("novelStudio.character.voice")}</p>
      <div className="grid grid-cols-2 gap-2.5">
        <Field label={t("novelStudio.character.maxSentenceChars")}>
          <input {...bind("maxSentenceChars")} type="number" inputMode="numeric" min={1} max={500} placeholder={t("novelStudio.noLimit")} />
        </Field>
        <Field label={t("novelStudio.character.maxTurnChars")}>
          <input {...bind("maxTurnChars")} type="number" inputMode="numeric" min={1} max={5000} placeholder={t("novelStudio.useDefault")} />
        </Field>
      </div>
      <Field label={t("novelStudio.character.bannedWords")}>
        <textarea {...bind("bannedWords")} rows={1} placeholder={t("novelStudio.wordsHint")} />
      </Field>
      <Field label={t("novelStudio.character.catchphrases")}>
        <textarea {...bind("catchphrases")} rows={2} placeholder={t("novelStudio.character.catchphrasesPlaceholder")} />
      </Field>
      <p className="pt-1 text-xs font-semibold text-tx-primary">{t("novelStudio.character.state")}</p>
      <div className="grid grid-cols-2 gap-2.5">
        {CHARACTER_STATE_FIELDS.map((field) => (
          <Field key={field} label={t(`novelStudio.state.${field}`)}><textarea {...bind(field)} rows={1} maxLength={2000} /></Field>
        ))}
      </div>
      <FormActions saving={saving} disabled={!draft.name.trim()} onCancel={onDone} onRemove={character ? () => void remove() : undefined} />
    </form>
  );
}

function CharacterSummary({ character }: { character: NovelCharacter }) {
  const { t } = useTranslation();
  const voice = [
    character.maxSentenceChars && t("novelStudio.character.summary.sentence", { count: character.maxSentenceChars }),
    character.maxTurnChars && t("novelStudio.character.summary.turn", { count: character.maxTurnChars }),
    character.bannedWords.length > 0 && t("novelStudio.character.summary.banned", { count: character.bannedWords.length }),
    character.catchphrases.length > 0 && t("novelStudio.character.summary.catchphrases", { count: character.catchphrases.length }),
  ].filter(Boolean).join(" · ");
  const states = CHARACTER_STATE_FIELDS.filter((field) => character.state[field]);
  return (
    <>
      <span className="flex items-baseline gap-1.5">
        <span className="truncate text-[13px] font-medium text-tx-primary">{character.name}</span>
        {character.aliases.length > 0 && <span className="truncate text-[11px] text-tx-tertiary">{character.aliases.join("、")}</span>}
      </span>
      {character.goal && <span className="line-clamp-1 text-xs leading-5 text-tx-secondary">{character.goal}</span>}
      {voice && <span className="block truncate text-[11px] leading-5 text-tx-tertiary">{voice}</span>}
      {states.length > 0 && (
        <span className="mt-0.5 flex flex-wrap gap-1">
          {states.map((field) => (
            <span key={field} className="max-w-full truncate rounded-md bg-app-hover px-1.5 text-[11px] leading-5 text-tx-secondary">
              {t(`novelStudio.state.${field}`)} {character.state[field]}
            </span>
          ))}
        </span>
      )}
    </>
  );
}

export default function CharacterSection({ detail }: { detail: NovelProjectDetail }) {
  const { t } = useTranslation();
  const [adding, setAdding] = useState(false);
  const { canEdit } = detail.project;
  return (
    <div className="space-y-2">
      {canEdit && !adding && (
        <MiniButton tone="primary" className="w-full" onClick={() => setAdding(true)}>
          <Plus size={12} />
          {t("novelStudio.character.add")}
        </MiniButton>
      )}
      {adding && (
        <div className="rounded-2xl bg-app-hover/45">
          <CharacterForm character={null} onDone={() => setAdding(false)} />
        </div>
      )}
      {detail.characters.map((character) => (
        <ItemCard
          key={character.id}
          label={t("novelStudio.character.editLabel", { name: character.name })}
          canEdit={canEdit}
          summary={<CharacterSummary character={character} />}
        >
          {(close) => <CharacterForm character={character} onDone={close} />}
        </ItemCard>
      ))}
      {detail.characters.length === 0 && !adding && (
        <EmptyHint icon={<UserRound size={20} />}>{t("novelStudio.character.empty")}</EmptyHint>
      )}
    </div>
  );
}
