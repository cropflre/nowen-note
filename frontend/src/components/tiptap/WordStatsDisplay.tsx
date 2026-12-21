import React, { forwardRef, useImperativeHandle, useState } from "react";

type WordStats = { chars: number; charsNoSpace: number; words: number };
export type WordStatsHandle = { update: (stats: WordStats) => void };

export const WordStatsDisplay = React.memo(forwardRef<WordStatsHandle, {
  wordsLabel: string;
  charsLabel: string;
}>(function WordStatsDisplay({ wordsLabel, charsLabel }, ref) {
  const [stats, setStats] = useState<WordStats>({ chars: 0, charsNoSpace: 0, words: 0 });
  useImperativeHandle(ref, () => ({ update: setStats }), []);
  return (
    <>
      <span>{stats.words}{wordsLabel}</span>
      <span className="max-md:hidden">·</span>
      <span>{stats.charsNoSpace}{charsLabel}</span>
    </>
  );
}));
