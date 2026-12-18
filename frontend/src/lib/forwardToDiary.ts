import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import i18n from "@/i18n";

const MAX_DIARY_SELECTION_LENGTH = 4000;

/**
 * 将编辑器选中文本整理为说说正文，并在存在笔记标题时附带来源标注。
 */
export function buildDiaryContentFromSelection(
  selectedText: string,
  noteTitle?: string | null,
): string {
  const cleaned = selectedText
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!cleaned) return "";

  const truncated =
    cleaned.length > MAX_DIARY_SELECTION_LENGTH
      ? `${cleaned.slice(0, MAX_DIARY_SELECTION_LENGTH).trimEnd()}…`
      : cleaned;

  const title = typeof noteTitle === "string" ? noteTitle.trim() : "";
  if (!title) return truncated;
  return `${truncated}\n\n—— 摘自《${title}》`;
}

/**
 * 一键将选中文本转发为一条说说。
 */
export async function forwardSelectionToDiary(
  selectedText: string,
  noteTitle?: string | null,
): Promise<boolean> {
  const contentText = buildDiaryContentFromSelection(selectedText, noteTitle);
  if (!contentText) {
    toast.warning(i18n.t("tiptap.forwardToDiaryEmpty", { defaultValue: "请先选中要转发的文字" }));
    return false;
  }
  try {
    await api.postDiary({ contentText });
    window.dispatchEvent(new CustomEvent("nowen:diary-updated"));
    toast.success(i18n.t("tiptap.forwardToDiarySuccess", { defaultValue: "已转发到说说" }));
    return true;
  } catch (err) {
    console.error("Failed to forward selection to diary:", err);
    toast.error(
      (err as { message?: string } | null)?.message || i18n.t("tiptap.forwardToDiaryFailed", { defaultValue: "转发到说说失败" }),
    );
    return false;
  }
}
