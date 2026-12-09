import { useState } from "react";
import { RotateCcw, Save } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DEFAULT_NOVEL_PROMPTS, MAX_PROMPT_LENGTH, resolveNovelPrompt, type NovelAction } from "@/lib/novelEngine";
import { novelStudioApi } from "@/lib/novelStudioApi";
import { toast } from "@/lib/toast";
import { useNovelStudio } from "./novelStudioContext";
import { Disclosure, inputClass, MiniButton } from "./novelStudioUi";

function PromptForm({ action, stored }: { action: NovelAction; stored: string }) {
  const { t } = useTranslation();
  const { project } = useNovelStudio();
  const { detail } = project;
  const [text, setText] = useState(stored);
  const [saving, setSaving] = useState(false);
  const canEdit = Boolean(detail && detail.project.canEdit);

  const save = async (value: string) => {
    if (!detail) return;
    // 与默认相同或留空就不存，以后默认提示词升级时能跟着走
    const prompts = { ...detail.project.prompts };
    if (value.trim() && value.trim() !== DEFAULT_NOVEL_PROMPTS[action]) prompts[action] = value.trim();
    else delete prompts[action];
    setSaving(true);
    const saved = await project.run((id) => novelStudioApi.update(id, { prompts }));
    setSaving(false);
    if (saved) toast.success(t("novelStudio.writer.promptSaved"));
  };

  return (
    <>
      <textarea
        aria-label={t("novelStudio.writer.prompt")}
        className={`${inputClass} font-mono text-xs leading-5`}
        rows={10}
        maxLength={MAX_PROMPT_LENGTH}
        readOnly={!canEdit}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {canEdit ? (
        <div className="flex justify-end gap-1.5">
          <MiniButton
            disabled={saving || text === DEFAULT_NOVEL_PROMPTS[action]}
            onClick={() => {
              setText(DEFAULT_NOVEL_PROMPTS[action]);
              if (stored !== DEFAULT_NOVEL_PROMPTS[action]) void save("");
            }}
          >
            <RotateCcw size={12} />
            {t("novelStudio.writer.promptReset")}
          </MiniButton>
          <MiniButton tone="primary" busy={saving} disabled={text === stored} onClick={() => void save(text)}>
            <Save size={12} />
            {t("novelStudio.writer.promptSave")}
          </MiniButton>
        </div>
      ) : (
        <p className="text-[11px] leading-4 text-tx-tertiary">{t("novelStudio.writer.promptNeedsProject")}</p>
      )}
    </>
  );
}

/** 每个动作的系统提示词都能改，存在作品里，MCP 侧同样生效 */
export default function PromptEditor({ action }: { action: NovelAction }) {
  const { t } = useTranslation();
  const { project } = useNovelStudio();
  const templates = project.detail ? project.detail.project.prompts : null;
  const stored = resolveNovelPrompt(action, templates);
  return (
    <Disclosure
      title={t("novelStudio.writer.prompt")}
      hint={t(templates && templates[action] ? "novelStudio.writer.promptCustom" : "novelStudio.writer.promptDefault")}
    >
      <PromptForm key={`${project.projectId}|${action}|${stored}`} action={action} stored={stored} />
    </Disclosure>
  );
}
