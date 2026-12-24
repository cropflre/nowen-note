import { useSyncExternalStore } from "react";
import type { NoteEditorHeading } from "@/components/editors/types";

/**
 * 当前笔记的大纲。放在 React 状态之外：正文里多一个字，后面所有标题的位置都会变，
 * 只应让打开着的大纲面板重画，不应带着整个编辑区和工具栏一起重画。
 */
export interface HeadingsStore {
  get: () => NoteEditorHeading[];
  set: (headings: NoteEditorHeading[]) => void;
  subscribe: (listener: () => void) => () => void;
}

const sameHeadings = (left: NoteEditorHeading[], right: NoteEditorHeading[]): boolean => left === right
  || (left.length === right.length && left.every((heading, index) => {
    const other = right[index];
    return heading.id === other.id && heading.level === other.level && heading.text === other.text && heading.pos === other.pos;
  }));

export function createHeadingsStore(): HeadingsStore {
  let current: NoteEditorHeading[] = [];
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (headings) => {
      if (sameHeadings(current, headings)) return;
      current = headings;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const useHeadings = (store: HeadingsStore): NoteEditorHeading[] => useSyncExternalStore(store.subscribe, store.get);
