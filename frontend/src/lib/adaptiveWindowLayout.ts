export type AdaptiveWindowClass = "compact" | "medium" | "expanded";

export const MEDIUM_WINDOW_MIN_WIDTH = 600;
// Match the md breakpoint used by the persistent sidebar and navigation rail.
export const EXPANDED_WINDOW_MIN_WIDTH = 768;
export const COMPACT_WINDOW_MAX_HEIGHT = 480;
export const MEDIUM_NOTE_LIST_MIN_WIDTH = 264;
export const MEDIUM_NOTE_LIST_MAX_WIDTH = 320;
export const MEDIUM_NOTE_LIST_WIDTH_RATIO = 0.42;

export function resolveAdaptiveWindowClass(
  width: number,
  height: number,
): AdaptiveWindowClass {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return "compact";
  if (width < MEDIUM_WINDOW_MIN_WIDTH || height < COMPACT_WINDOW_MAX_HEIGHT) return "compact";
  if (width < EXPANDED_WINDOW_MIN_WIDTH) return "medium";
  return "expanded";
}
export interface AdaptiveNoteWorkspacePanesInput {
  windowClass: AdaptiveWindowClass;
  editorFullscreen: boolean;
  hasSplit: boolean;
  showDesktopNoteList: boolean;
  mobileView: "list" | "editor";
}

export interface AdaptiveNoteWorkspacePanes {
  mediumTwoPane: boolean;
  mountNoteList: boolean;
  showMobileNoteList: boolean;
  showEditorPane: boolean;
}

export function resolveMediumNoteListWidth(viewportWidth: number): number {
  const proportionalWidth = Math.round(viewportWidth * MEDIUM_NOTE_LIST_WIDTH_RATIO);
  return Math.min(
    MEDIUM_NOTE_LIST_MAX_WIDTH,
    Math.max(MEDIUM_NOTE_LIST_MIN_WIDTH, proportionalWidth),
  );
}

export function resolveAdaptiveNoteWorkspacePanes(
  input: AdaptiveNoteWorkspacePanesInput,
): AdaptiveNoteWorkspacePanes {
  const mediumTwoPane = input.windowClass === "medium"
    && !input.editorFullscreen
    && !input.hasSplit;
  const persistentNoteList = input.showDesktopNoteList || mediumTwoPane;
  return {
    mediumTwoPane,
    // 桌面折叠时 md:hidden 仍会触发列表、分享状态与知识树请求，按实际可见性挂载。
    mountNoteList: !input.editorFullscreen && (persistentNoteList
      || (input.windowClass !== "expanded" && input.mobileView === "list")),
    showMobileNoteList: !input.editorFullscreen && (mediumTwoPane || input.mobileView === "list"),
    showEditorPane: mediumTwoPane || input.editorFullscreen || input.mobileView === "editor",
  };
}

export function shouldShowMobileFocusToggle(
  windowClass: AdaptiveWindowClass,
  editorFullscreen: boolean,
): boolean {
  return windowClass === "medium" || editorFullscreen;
}
