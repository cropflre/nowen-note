import React, { forwardRef, useImperativeHandle, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WordStatsHandle } from "@/components/tiptap/WordStatsDisplay";

/** Markdown 编辑器底部的字数。自己持有数字，更新时只重画这几个字，不带着整个编辑器重画。 */
export const MarkdownWordStats = React.memo(forwardRef<WordStatsHandle>(function MarkdownWordStats(_props, ref) {
  const { t } = useTranslation();
  const [stats, setStats] = useState({ chars: 0, charsNoSpace: 0, words: 0 });
  useImperativeHandle(ref, () => ({ update: setStats }), []);
  return (
    <>
      <span>{stats.chars}{t("tiptap.chars")}</span>
      <span className="opacity-60">·</span>
      <span>{stats.words}{t("tiptap.words")}</span>
    </>
  );
}));
