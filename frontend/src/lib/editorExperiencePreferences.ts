import { useCallback, useEffect, useState } from "react";

/**
 * 编辑器书写体验偏好（Issue #953）。
 *
 * 保存在本地 localStorage，并通过 CustomEvent 在工具栏、选区/右键菜单、
 * 块拖拽手柄与设置面板之间实时同步，不影响服务端偏好白名单与历史兼容性。
 */

export type ToolbarGroupId =
  | "blockMenu"
  | "history"
  | "headings"
  | "textStyle"
  | "typography"
  | "linkCode"
  | "lists"
  | "quoteCodeBlock"
  | "media"
  | "advancedBlocks"
  | "indentAlign"
  | "searchCapture";

export type SelectionMenuStyle = "horizontal" | "vertical";

export type SelectionToolbarPosition = "follow" | "top" | "bottom" | { left: number; top: number };

function normalizeToolbarPosition(value: SelectionToolbarPosition | undefined): SelectionToolbarPosition {
  if (value === "top" || value === "bottom") return value;
  if (value && typeof value === "object" && Number.isFinite(value.left) && Number.isFinite(value.top)) {
    return { left: value.left, top: value.top };
  }
  return "follow";
}

export type SelectionMenuGroupId =
  | "ai"
  | "clipboard"
  | "format"
  | "typography"
  | "codeLink"
  | "block"
  | "capture";

export interface EditorExperiencePreferences {
  /** 顶部工具栏隐藏的功能分组 */
  hiddenToolbarGroups: ToolbarGroupId[];
  /** 是否显示行首 6 个点块操作手柄 */
  showBlockHandle: boolean;
  /** 选区悬浮菜单风格：横向精简条 / Windows 10 风格竖向菜单 */
  selectionMenuStyle: SelectionMenuStyle;
  selectionToolbarPosition: SelectionToolbarPosition;
  /** 选区/右键菜单隐藏的功能分组 */
  hiddenSelectionMenuGroups: SelectionMenuGroupId[];
  /** 是否在富文本编辑区启用增强右键菜单（整合剪贴板 + 常用格式 + 块操作） */
  enableEditorContextMenu: boolean;
  /** 默认是否展示图片边框与投影（单张图片也可在图片操作栏单独覆盖） */
  showImageBorder: boolean;
}

export const ALL_TOOLBAR_GROUPS: readonly ToolbarGroupId[] = [
  "blockMenu",
  "history",
  "headings",
  "textStyle",
  "typography",
  "linkCode",
  "lists",
  "quoteCodeBlock",
  "media",
  "advancedBlocks",
  "indentAlign",
  "searchCapture",
] as const;

export const COMPACT_HIDDEN_TOOLBAR_GROUPS: readonly ToolbarGroupId[] = [
  "blockMenu",
  "quoteCodeBlock",
  "advancedBlocks",
  "indentAlign",
  "searchCapture",
] as const;

export const ALL_SELECTION_MENU_GROUPS: readonly SelectionMenuGroupId[] = [
  "ai",
  "clipboard",
  "format",
  "typography",
  "codeLink",
  "block",
  "capture",
] as const;

export const DEFAULT_EDITOR_EXPERIENCE_PREFS: EditorExperiencePreferences = {
  hiddenToolbarGroups: [],
  showBlockHandle: true,
  selectionMenuStyle: "horizontal",
  selectionToolbarPosition: "follow",
  hiddenSelectionMenuGroups: [],
  enableEditorContextMenu: true,
  showImageBorder: true,
};

export const EDITOR_EXPERIENCE_STORAGE_KEY = "nowen.editor-experience-prefs.v1";
const CHANGE_EVENT = "nowen:editor-experience-prefs-changed";

const VALID_TOOLBAR_SET = new Set<string>(ALL_TOOLBAR_GROUPS);
const VALID_MENU_SET = new Set<string>(ALL_SELECTION_MENU_GROUPS);

export function normalizeEditorExperiencePrefs(input: unknown): EditorExperiencePreferences {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {
      ...DEFAULT_EDITOR_EXPERIENCE_PREFS,
      hiddenToolbarGroups: [...DEFAULT_EDITOR_EXPERIENCE_PREFS.hiddenToolbarGroups],
      hiddenSelectionMenuGroups: [...DEFAULT_EDITOR_EXPERIENCE_PREFS.hiddenSelectionMenuGroups],
    };
  }
  const raw = input as Partial<EditorExperiencePreferences>;
  const hiddenToolbarGroups = Array.isArray(raw.hiddenToolbarGroups)
    ? Array.from(new Set(raw.hiddenToolbarGroups.filter((id): id is ToolbarGroupId => typeof id === "string" && VALID_TOOLBAR_SET.has(id))))
    : [...DEFAULT_EDITOR_EXPERIENCE_PREFS.hiddenToolbarGroups];
  const hiddenSelectionMenuGroups = Array.isArray(raw.hiddenSelectionMenuGroups)
    ? Array.from(new Set(raw.hiddenSelectionMenuGroups.filter((id): id is SelectionMenuGroupId => typeof id === "string" && VALID_MENU_SET.has(id))))
    : [...DEFAULT_EDITOR_EXPERIENCE_PREFS.hiddenSelectionMenuGroups];

  return {
    hiddenToolbarGroups,
    showBlockHandle: typeof raw.showBlockHandle === "boolean"
      ? raw.showBlockHandle
      : DEFAULT_EDITOR_EXPERIENCE_PREFS.showBlockHandle,
    selectionToolbarPosition: normalizeToolbarPosition(raw.selectionToolbarPosition),
    selectionMenuStyle: raw.selectionMenuStyle === "vertical" || raw.selectionMenuStyle === "horizontal"
      ? raw.selectionMenuStyle
      : DEFAULT_EDITOR_EXPERIENCE_PREFS.selectionMenuStyle,
    hiddenSelectionMenuGroups,
    enableEditorContextMenu: typeof raw.enableEditorContextMenu === "boolean"
      ? raw.enableEditorContextMenu
      : DEFAULT_EDITOR_EXPERIENCE_PREFS.enableEditorContextMenu,
    showImageBorder: typeof raw.showImageBorder === "boolean"
      ? raw.showImageBorder
      : DEFAULT_EDITOR_EXPERIENCE_PREFS.showImageBorder,
  };
}

export function readEditorExperiencePrefs(): EditorExperiencePreferences {
  try {
    const raw = localStorage.getItem(EDITOR_EXPERIENCE_STORAGE_KEY);
    if (!raw) return normalizeEditorExperiencePrefs(null);
    return normalizeEditorExperiencePrefs(JSON.parse(raw));
  } catch {
    return normalizeEditorExperiencePrefs(null);
  }
}

export function writeEditorExperiencePrefs(
  patch: Partial<EditorExperiencePreferences>,
): EditorExperiencePreferences {
  const next = normalizeEditorExperiencePrefs({
    ...readEditorExperiencePrefs(),
    ...patch,
  });
  try {
    localStorage.setItem(EDITOR_EXPERIENCE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 隐私模式或存储受限时仍通知内存态
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<EditorExperiencePreferences>(CHANGE_EVENT, { detail: next }));
  }
  return next;
}

export function useEditorExperiencePrefs(): {
  prefs: EditorExperiencePreferences;
  updatePrefs: (patch: Partial<EditorExperiencePreferences>) => void;
  toggleToolbarGroup: (group: ToolbarGroupId) => void;
  toggleSelectionMenuGroup: (group: SelectionMenuGroupId) => void;
  applyToolbarPreset: (preset: "full" | "compact") => void;
  resetPrefs: () => void;
} {
  const [prefs, setPrefs] = useState<EditorExperiencePreferences>(readEditorExperiencePrefs);

  useEffect(() => {
    const onCustom = (event: Event) => {
      const detail = (event as CustomEvent<EditorExperiencePreferences>).detail;
      setPrefs(detail ? normalizeEditorExperiencePrefs(detail) : readEditorExperiencePrefs());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === EDITOR_EXPERIENCE_STORAGE_KEY) {
        setPrefs(readEditorExperiencePrefs());
      }
    };
    window.addEventListener(CHANGE_EVENT, onCustom);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, onCustom);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const updatePrefs = useCallback((patch: Partial<EditorExperiencePreferences>) => {
    setPrefs(writeEditorExperiencePrefs(patch));
  }, []);

  const toggleToolbarGroup = useCallback((group: ToolbarGroupId) => {
    const current = readEditorExperiencePrefs();
    const exists = current.hiddenToolbarGroups.includes(group);
    const nextHidden = exists
      ? current.hiddenToolbarGroups.filter((g) => g !== group)
      : [...current.hiddenToolbarGroups, group];
    setPrefs(writeEditorExperiencePrefs({ hiddenToolbarGroups: nextHidden }));
  }, []);

  const toggleSelectionMenuGroup = useCallback((group: SelectionMenuGroupId) => {
    const current = readEditorExperiencePrefs();
    const exists = current.hiddenSelectionMenuGroups.includes(group);
    const nextHidden = exists
      ? current.hiddenSelectionMenuGroups.filter((g) => g !== group)
      : [...current.hiddenSelectionMenuGroups, group];
    setPrefs(writeEditorExperiencePrefs({ hiddenSelectionMenuGroups: nextHidden }));
  }, []);

  const applyToolbarPreset = useCallback((preset: "full" | "compact") => {
    setPrefs(
      writeEditorExperiencePrefs({
        hiddenToolbarGroups: preset === "compact" ? [...COMPACT_HIDDEN_TOOLBAR_GROUPS] : [],
      }),
    );
  }, []);

  const resetPrefs = useCallback(() => {
    setPrefs(writeEditorExperiencePrefs(DEFAULT_EDITOR_EXPERIENCE_PREFS));
  }, []);

  return {
    prefs,
    updatePrefs,
    toggleToolbarGroup,
    toggleSelectionMenuGroup,
    applyToolbarPreset,
    resetPrefs,
  };
}
