import { createContext, useContext } from "react";
import type { EditorLineEdit } from "@/lib/editorLineModel";
import type { ContextPackRequest, LineRange, NovelLine, NovelRuleOverrides } from "@/lib/novelEngine";
import type { Note } from "@/types";
import type { ChapterScan } from "./useChapterAnalysis";
import type { NovelProjectState } from "./useNovelProject";

export type NovelTab = "lint" | "dialogue" | "bible" | "writer";
export type BibleSection = "characters" | "foreshadowings" | "style-anchors" | "context";

/** 要在正文里定位的位置；行列号从 1 起 */
export interface LocateTarget {
  line: number;
  endLine?: number;
  column?: number;
  match?: string;
}

/** 本章上下文包的填写内容，设定库与 AI 写作共用；列表为 null 表示全部带上 */
export interface PackDraft {
  chapterNumber: number | null;
  intent: string;
  pov: string;
  characters: string[] | null;
  foreshadowings: string[] | null;
  styleAnchors: string[] | null;
  extraBannedWords: string;
}

export interface PolishRequest {
  noteId: string;
  range: LineRange;
}

export interface NovelStudioValue {
  note: Note;
  /** 当前笔记可以写入（未锁定、未加密、有编辑权限） */
  canWrite: boolean;
  /** 本章章节号：优先取标题，其次取作品进度 */
  chapter: number | null;
  project: NovelProjectState;
  rules: NovelRuleOverrides;
  saveRules: (rules: NovelRuleOverrides) => Promise<boolean>;
  strictMode: boolean;
  setStrictMode: (strict: boolean) => void;
  scan: ChapterScan | null;
  scanning: boolean;
  scanNow: () => ChapterScan;
  /** 滚动到原文并选中；basis 是行号所依据的正文，默认为最近一次扫描 */
  locate: (target: LocateTarget, basis?: readonly NovelLine[]) => void;
  applyEdits: (edits: readonly EditorLineEdit[], message: string) => boolean;
  insertMarkdown: (markdown: string, where: "cursor" | "end", message: string) => boolean;
  pack: PackDraft;
  setPack: (patch: Partial<PackDraft>) => void;
  packRequest: ContextPackRequest;
  openTab: (tab: NovelTab) => void;
  bibleSection: BibleSection;
  openBible: (section: BibleSection) => void;
  polishRequest: PolishRequest | null;
  requestPolish: (range: LineRange | null) => void;
}

export const NovelStudioContext = createContext<NovelStudioValue | null>(null);

export function useNovelStudio(): NovelStudioValue {
  const value = useContext(NovelStudioContext);
  if (!value) throw new Error("useNovelStudio must be used inside NovelStudioPanel");
  return value;
}
