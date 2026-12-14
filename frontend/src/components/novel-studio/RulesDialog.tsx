import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_THRESHOLDS,
  normalizeRuleOverrides,
  normalizeWordList,
  type NovelRuleOverrides,
  type NovelThresholdOverrides,
} from "@/lib/novelEngine";
import { useNovelStudio } from "./novelStudioContext";
import { Dialog, Field, inputClass } from "./novelStudioUi";
import { splitWords } from "./wordList";

const THRESHOLD_FIELDS: ReadonlyArray<{ key: keyof NovelThresholdOverrides; step: number }> = [
  { key: "functionWordDensity", step: 0.1 },
  { key: "strictFunctionWordDensity", step: 0.1 },
  { key: "sentenceCv", step: 0.01 },
  { key: "strictSentenceCv", step: 0.01 },
  { key: "wallTextChars", step: 1 },
  { key: "maxTurnChars", step: 1 },
];
const WORD_FIELDS = ["bannedWords", "fillerWords", "ignoredWords"] as const;

/** 自定义词表与阈值：有作品时存进作品（MCP 质检同样生效），否则只存本机 */
export default function RulesDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { rules, saveRules, project } = useNovelStudio();
  const { detail } = project;
  const readOnly = Boolean(detail && !detail.project.canEdit);
  const [words, setWords] = useState(() => ({
    bannedWords: (rules.bannedWords || []).join("\n"),
    fillerWords: (rules.fillerWords || []).join("\n"),
    ignoredWords: (rules.ignoredWords || []).join("\n"),
  }));
  const [thresholds, setThresholds] = useState<Partial<Record<keyof NovelThresholdOverrides, string>>>(() => {
    const result: Partial<Record<keyof NovelThresholdOverrides, string>> = {};
    THRESHOLD_FIELDS.forEach(({ key }) => {
      const value = rules.thresholds?.[key];
      if (value !== undefined) result[key] = String(value);
    });
    return result;
  });
  const [saving, setSaving] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (saving) return;
    const custom: NovelThresholdOverrides = {};
    THRESHOLD_FIELDS.forEach(({ key }) => {
      const text = (thresholds[key] || "").trim();
      const value = Number(text);
      // 留空或与默认值相同就不存，以后默认规则调整时能跟着走
      if (text && Number.isFinite(value) && value !== DEFAULT_THRESHOLDS[key]) custom[key] = value;
    });
    const next: NovelRuleOverrides = normalizeRuleOverrides({
      ...(rules.strictMode === undefined ? {} : { strictMode: rules.strictMode }),
      thresholds: custom,
      bannedWords: normalizeWordList(splitWords(words.bannedWords)),
      fillerWords: normalizeWordList(splitWords(words.fillerWords)),
      ignoredWords: normalizeWordList(splitWords(words.ignoredWords)),
    });
    setSaving(true);
    const saved = await saveRules(next);
    setSaving(false);
    if (saved) onClose();
  };

  return (
    <Dialog
      open
      title={t("novelStudio.rules.title")}
      onClose={onClose}
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>{t("novelStudio.cancel")}</Button>
          <Button type="submit" form="novel-rules-form" size="sm" disabled={saving || readOnly}>{t("novelStudio.save")}</Button>
        </>
      )}
    >
      <form id="novel-rules-form" onSubmit={(event) => void submit(event)} className="space-y-4">
        <p className="text-xs leading-5 text-tx-tertiary">
          {detail
            ? t(readOnly ? "novelStudio.rules.scopeReadOnly" : "novelStudio.rules.scopeProject", { title: detail.project.title })
            : t("novelStudio.rules.scopeLocal")}
        </p>
        {WORD_FIELDS.map((key) => (
          <Field key={key} label={t(`novelStudio.rules.${key}`)} hint={t(`novelStudio.rules.${key}Hint`)}>
            <textarea
              className={inputClass}
              rows={2}
              disabled={readOnly}
              value={words[key]}
              placeholder={t("novelStudio.rules.wordsPlaceholder")}
              onChange={(event) => setWords({ ...words, [key]: event.target.value })}
            />
          </Field>
        ))}
        <div className="grid grid-cols-2 gap-3">
          {THRESHOLD_FIELDS.map(({ key, step }) => (
            <Field key={key} label={t(`novelStudio.rules.thresholds.${key}`)}>
              <input
                type="number"
                inputMode="decimal"
                step={step}
                min={0}
                className={inputClass}
                disabled={readOnly}
                value={thresholds[key] || ""}
                placeholder={String(DEFAULT_THRESHOLDS[key])}
                onChange={(event) => setThresholds({ ...thresholds, [key]: event.target.value })}
              />
            </Field>
          ))}
        </div>
        <p className="text-[11px] leading-4 text-tx-tertiary">{t("novelStudio.rules.thresholdsHint")}</p>
      </form>
    </Dialog>
  );
}
