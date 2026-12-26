import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { NEW_NOTE_EVENT } from "@/lib/newNoteImmediateEdit";
import { SHORTCUT_OVERRIDES_CHANGED_EVENT } from "@/lib/shortcutOverrides";
import { formatShortcutForCommand } from "@/lib/shortcutRegistry";

/** 没有打开笔记时的新建入口。快捷键随平台和用户的设置变化。 */
export default function NewNoteHint() {
  const { t } = useTranslation();
  const [, refresh] = useState(0);
  useEffect(() => {
    const onChanged = () => refresh((count) => count + 1);
    window.addEventListener(SHORTCUT_OVERRIDES_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(SHORTCUT_OVERRIDES_CHANGED_EVENT, onChanged);
  }, []);
  const shortcut = formatShortcutForCommand("new-note");
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new CustomEvent(NEW_NOTE_EVENT))}
      className="flex items-center gap-3 mt-4 rounded-lg px-2 py-1 text-[11px] text-tx-secondary transition-colors hover:bg-app-hover hover:text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/50"
    >
      {shortcut && <kbd className="px-2 py-1 rounded-md bg-app-hover border border-app-border text-[10px] font-mono">{shortcut}</kbd>}
      <span>{t("editor.newNoteShortcut")}</span>
    </button>
  );
}
