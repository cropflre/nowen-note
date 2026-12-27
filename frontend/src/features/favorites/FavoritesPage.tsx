import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  ArrowUpRight,
  BrainCircuit,
  Check,
  Clock,
  FileCode2,
  FileText,
  Folder,
  FolderSearch,
  Grid2X2,
  LayoutGrid,
  List,
  Lock,
  Pin,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Star,
  StarOff,
  User as UserIcon,
  Workflow,
  X,
} from "lucide-react";
import { useApp, useAppActions } from "@/store/AppContext";
import { getCurrentWorkspace } from "@/lib/api";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { openNoteAppPath } from "@/lib/noteDeepLink";
import { pushSheetAppPath } from "@/lib/sheetDeepLink";
import { pushExcelAppPath } from "@/lib/excelDeepLink";
import { pushMindMapAppPath } from "@/lib/mindMapDeepLink";
import { revealKnowledgeTreeNote } from "@/lib/knowledgeTreeCreateVisibility";
import { formatTime } from "@/components/noteList/formatTime";
import { LegacyFavoritesNotice } from "@/components/noteList/LegacyFavoritesNotice";
import NoteColorMarkDot from "@/components/NoteColorMarkDot";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/lib/toast";
import { MOTION_EASE, MOTION_SPRING, staggerDelay } from "@/lib/motion";
import { cn } from "@/lib/utils";
import "@/components/center-playful.css";
import { countFavoritesByKind, filterAndSortFavorites } from "./favoritesModel";
import type {
  FavoriteFilter,
  FavoriteItem,
  FavoriteResourceKind,
  FavoriteSort,
  FavoriteViewLayout,
} from "./favoritesTypes";
import { useFavorites } from "./useFavorites";

const LAYOUT_STORAGE_KEY = "nowen.favorites.viewLayout.v1";
const SORT_STORAGE_KEY = "nowen.favorites.sort.v1";

const ALL_FILTER_TABS: readonly FavoriteFilter[] = ["all", "note", "markdown", "sheet", "mindmap"];

const SORT_OPTIONS: readonly FavoriteSort[] = [
  "updated_desc",
  "created_desc",
  "updated_asc",
  "title_asc",
];

const KIND_META: Record<
  FavoriteResourceKind,
  {
    icon: typeof FileText;
    wellClass: string;
    chipClass: string;
    accentBar: string;
  }
> = {
  note: {
    icon: FileText,
    wellClass: "bg-sky-500/12 text-sky-600 ring-1 ring-sky-500/20 dark:bg-sky-400/15 dark:text-sky-300 dark:ring-sky-400/25",
    chipClass: "bg-sky-500/10 text-sky-700 dark:bg-sky-400/15 dark:text-sky-300",
    accentBar: "from-sky-400/75 via-amber-300/60 to-transparent",
  },
  markdown: {
    icon: FileCode2,
    wellClass: "bg-indigo-500/12 text-indigo-600 ring-1 ring-indigo-500/20 dark:bg-indigo-400/15 dark:text-indigo-300 dark:ring-indigo-400/25",
    chipClass: "bg-indigo-500/10 text-indigo-700 dark:bg-indigo-400/15 dark:text-indigo-300",
    accentBar: "from-indigo-400/75 via-sky-400/55 to-transparent",
  },
  sheet: {
    icon: Grid2X2,
    wellClass: "bg-emerald-500/12 text-emerald-600 ring-1 ring-emerald-500/20 dark:bg-emerald-400/15 dark:text-emerald-300 dark:ring-emerald-400/25",
    chipClass: "bg-emerald-500/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300",
    accentBar: "from-emerald-400/75 via-teal-400/55 to-transparent",
  },
  mindmap: {
    icon: BrainCircuit,
    wellClass: "bg-violet-500/12 text-violet-600 ring-1 ring-violet-500/20 dark:bg-violet-400/15 dark:text-violet-300 dark:ring-violet-400/25",
    chipClass: "bg-violet-500/10 text-violet-700 dark:bg-violet-400/15 dark:text-violet-300",
    accentBar: "from-violet-400/75 via-fuchsia-400/55 to-transparent",
  },
};

function loadLayoutPreference(): FavoriteViewLayout {
  try {
    return localStorage.getItem(LAYOUT_STORAGE_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

function loadSortPreference(): FavoriteSort {
  try {
    const saved = localStorage.getItem(SORT_STORAGE_KEY);
    if (saved === "updated_desc" || saved === "updated_asc" || saved === "created_desc" || saved === "title_asc") {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return "updated_desc";
}

function FavoriteKindIcon({ item, size }: { item: FavoriteItem; size: number }) {
  if (item.kind === "mindmap" && item.diagramKind === "flowchart") {
    return <Workflow size={size} />;
  }
  const Icon = KIND_META[item.kind].icon;
  return <Icon size={size} />;
}

/** 俏皮星光收藏盒插画：悬停微晃，点击弹跳互动；遵循 prefers-reduced-motion。 */
function PlayfulFavoritesScene({
  isSearchEmpty,
  onBoop,
}: {
  isSearchEmpty: boolean;
  onBoop: () => void;
}) {
  const reducedMotion = useReducedMotion();
  const [boops, setBoops] = useState(0);

  return (
    <motion.button
      type="button"
      onClick={() => {
        setBoops((count) => count + 1);
        onBoop();
      }}
      aria-hidden="true"
      tabIndex={-1}
      className="group relative mx-auto mb-5 flex h-32 w-32 cursor-pointer items-center justify-center rounded-full focus:outline-none"
      whileHover={reducedMotion ? undefined : { scale: 1.05 }}
      whileTap={reducedMotion ? undefined : { scale: 0.94 }}
      animate={
        reducedMotion
          ? undefined
          : boops > 0
            ? { y: [0, -10, 0], rotate: [0, -6, 6, 0] }
            : { y: [0, -4, 0] }
      }
      transition={
        boops > 0
          ? { duration: 0.45, ease: MOTION_EASE.enter }
          : { duration: 3.5, repeat: Infinity, ease: "easeInOut" }
      }
    >
      <span className="pointer-events-none absolute inset-2 rounded-full bg-gradient-to-tr from-amber-400/22 via-orange-300/14 to-sky-400/18 blur-xl transition-opacity duration-300 group-hover:opacity-100 dark:from-amber-400/16 dark:via-violet-500/14 dark:to-sky-400/14" />

      <span className="nowen-scene-star pointer-events-none absolute right-2 top-3 text-amber-400 dark:text-amber-300">
        <Sparkles size={16} />
      </span>
      <span className="nowen-scene-star nowen-scene-star--late pointer-events-none absolute bottom-4 left-2.5 h-2.5 w-2.5 rounded-full bg-amber-400/55 dark:bg-amber-300/45" />
      <span className="nowen-scene-star pointer-events-none absolute left-4 top-5 h-2 w-2 rounded-full bg-sky-400/55 dark:bg-sky-300/45" />

      {isSearchEmpty ? (
        <svg viewBox="0 0 96 96" className="relative h-24 w-24 drop-shadow-sm" fill="none">
          <circle cx="44" cy="44" r="24" className="fill-app-elevated stroke-amber-500/65 dark:stroke-amber-300/75" strokeWidth="3.2" />
          <path d="M62 62L78 78" className="stroke-amber-500/75 dark:stroke-amber-300/80" strokeWidth="5.2" strokeLinecap="round" />
          <path
            d="M44 31L47.1 38.4L55 39.2L49 44.4L50.8 52.2L44 48.1L37.2 52.2L39 44.4L33 39.2L40.9 38.4L44 31Z"
            className="fill-amber-400/25 stroke-amber-500 dark:fill-amber-300/25 dark:stroke-amber-300"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
        </svg>
      ) : (
        <svg viewBox="0 0 96 96" className="relative h-24 w-24 drop-shadow-sm" fill="none">
          {/* 收藏书签卡片 */}
          <rect
            x="22"
            y="22"
            width="52"
            height="58"
            rx="12"
            className="fill-app-elevated stroke-amber-500/60 dark:stroke-amber-300/70"
            strokeWidth="2.5"
          />
          {/* 顶部暖金丝带书签 */}
          <path
            d="M54 22V41L60 36.5L66 41V22"
            className="fill-amber-400/30 stroke-amber-500/80 transition-transform duration-300 ease-out group-hover:translate-y-0.5 dark:fill-amber-300/30 dark:stroke-amber-300"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          {/* 中央小星星 */}
          <path
            d="M42 40L45.2 47.4L53.2 48.1L47.1 53.4L48.9 61.2L42 57.1L35.1 61.2L36.9 53.4L30.8 48.1L38.8 47.4L42 40Z"
            className="fill-amber-400/35 stroke-amber-500 transition-transform duration-300 ease-out origin-[42px_51px] group-hover:rotate-12 group-hover:scale-105 dark:fill-amber-300/35 dark:stroke-amber-300"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          {/* 底部轻量笔记线 */}
          <path d="M32 69H64" className="stroke-app-border" strokeWidth="2.6" strokeLinecap="round" />
        </svg>
      )}
    </motion.button>
  );
}

export default function FavoritesPage() {
  const { state } = useApp();
  const workspaceId = getCurrentWorkspace();
  return <FavoritesCenter key={workspaceId} workspaceId={workspaceId} refreshToken={state.notesRefreshToken} />;
}

function FavoritesCenter({ workspaceId, refreshToken }: { workspaceId: string; refreshToken: number }) {
  const { t } = useTranslation();
  const actions = useAppActions();
  const reducedMotion = useReducedMotion();
  const favorites = useFavorites(workspaceId, refreshToken);

  const [filter, setFilter] = useState<FavoriteFilter>("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<FavoriteSort>(loadSortPreference);
  const [layout, setLayout] = useState<FavoriteViewLayout>(loadLayoutPreference);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [boopHint, setBoopHint] = useState(false);

  const counts = useMemo(() => countFavoritesByKind(favorites.items), [favorites.items]);
  const filterTabs = useMemo(
    () => ALL_FILTER_TABS.filter((tab) => tab !== "mindmap" || favorites.mindMapsEnabled || counts.mindmap > 0),
    [counts.mindmap, favorites.mindMapsEnabled],
  );
  const activeFilter: FavoriteFilter = filterTabs.includes(filter) ? filter : "all";

  const visibleItems = useMemo(
    () => filterAndSortFavorites(favorites.items, { filter: activeFilter, query, sort }),
    [activeFilter, favorites.items, query, sort],
  );

  const selectedItems = useMemo(
    () => favorites.items.filter((item) => selectedKeys.includes(item.key)),
    [favorites.items, selectedKeys],
  );

  const allVisibleSelected = visibleItems.length > 0 && visibleItems.every((item) => selectedKeys.includes(item.key));
  const disabled = favorites.loading || favorites.busy || favorites.error !== null;
  const isWorkspaceScope = workspaceId !== "personal";

  const handleSortChange = (nextSort: FavoriteSort) => {
    setSort(nextSort);
    try { localStorage.setItem(SORT_STORAGE_KEY, nextSort); } catch { /* ignore */ }
  };

  const handleLayoutChange = (nextLayout: FavoriteViewLayout) => {
    setLayout(nextLayout);
    try { localStorage.setItem(LAYOUT_STORAGE_KEY, nextLayout); } catch { /* ignore */ }
  };

  const toggleSelectItem = (key: string) => {
    setSelectedKeys((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]));
  };

  const toggleSelectAllVisible = (checked: boolean) => {
    setSelectedKeys((prev) => (
      checked
        ? [...new Set([...prev, ...visibleItems.map((item) => item.key)])]
        : prev.filter((key) => !visibleItems.some((item) => item.key === key))
    ));
  };

  const openFavorite = (item: FavoriteItem) => {
    if (item.source === "mindmap") {
      pushMindMapAppPath(item.id);
      return;
    }
    if (item.noteType === "excel") {
      pushExcelAppPath(item.id);
      return;
    }
    if (item.noteType === "sheet") {
      pushSheetAppPath(item.id);
      return;
    }
    openNoteAppPath(item.id);
  };

  const revealInTree = (item: FavoriteItem) => {
    if (item.source !== "note") return;
    openFavorite(item);
    revealKnowledgeTreeNote(item.id, true, item.notebookId);
  };

  const handleUnfavorite = async (targets: FavoriteItem[], requireConfirm = false) => {
    if (targets.length === 0 || favorites.busy) return;
    if (requireConfirm) {
      const ok = await confirm({
        title: t("favoritesCenter.batchUnfavorite"),
        description: t("favoritesCenter.batchUnfavoriteConfirm", { count: targets.length }),
        confirmText: t("favoritesCenter.unfavorite"),
        cancelText: t("common.cancel"),
      });
      if (!ok) return;
    }

    const result = await favorites.unfavorite(targets);
    if (result.succeededKeys.length > 0) {
      setSelectedKeys((prev) => prev.filter((key) => !result.succeededKeys.includes(key)));
    }

    if (result.failures.length > 0 && result.succeededKeys.length > 0) {
      toast.warning(
        t("favoritesCenter.partial", {
          count: result.succeededKeys.length,
          failed: result.failures.length,
        }),
      );
    } else if (result.failures.length > 0) {
      toast.error(result.failures[0].error || t("favoritesCenter.operationFailed"));
    } else if (targets.length === 1) {
      toast.success(t("favoritesCenter.unfavoritedSingle", { title: targets[0].title }));
    } else {
      toast.success(t("favoritesCenter.unfavoritedBatch", { count: result.succeededKeys.length }));
    }
  };

  const resetFilters = () => {
    setFilter("all");
    setQuery("");
  };

  const goToAllNotes = () => {
    actions.setSelectedNotebook(null);
    actions.clearSelectedTags();
    actions.setSearchQuery("");
    actions.setViewMode("all");
    actions.setMobileView("list");
  };

  const getTypeBadgeLabel = (item: FavoriteItem) => {
    if (item.kind === "mindmap") {
      return item.diagramKind === "flowchart"
        ? t("favoritesCenter.flowchart")
        : t("favoritesCenter.mindmap");
    }
    if (item.kind === "sheet") {
      return item.noteType === "excel"
        ? t("favoritesCenter.excel")
        : t("favoritesCenter.sheet");
    }
    if (item.kind === "markdown") return "Markdown";
    if (item.noteType === "word") return "Word";
    if (item.noteType === "ppt") return "PPT";
    return t("favoritesCenter.note");
  };

  const subtitle = favorites.items.length === 0
    ? t("favoritesCenter.emptySubtitle")
    : counts.mindmap > 0
      ? t("favoritesCenter.summaryWithMindMaps", {
        notes: favorites.items.length - counts.mindmap,
        mindmaps: counts.mindmap,
      })
      : t("favoritesCenter.summaryNotesOnly", { count: favorites.items.length });

  const emptySubcopy = favorites.items.length > 0
    ? t("favoritesCenter.noMatchesHint")
    : boopHint
      ? t("favoritesCenter.emptyCheer")
      : t("favoritesCenter.emptyHint");

  return (
    <main
      data-favorites-page=""
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-app-bg text-tx-primary"
      aria-label={t("sidebar.favorites")}
    >
      {/* 柔和氛围渐变背景：日间温润透亮，暗色沉静微光 */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-60 bg-[radial-gradient(ellipse_70%_80%_at_16%_0%,rgba(245,158,11,0.12),transparent_70%),radial-gradient(ellipse_60%_70%_at_84%_0%,rgba(56,189,248,0.09),transparent_70%)] dark:bg-[radial-gradient(ellipse_70%_80%_at_16%_0%,rgba(245,158,11,0.14),transparent_70%),radial-gradient(ellipse_60%_70%_at_84%_0%,rgba(139,92,246,0.12),transparent_70%)]"
      />

      <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-5 md:px-8 md:py-7">
          {/* 顶部灵动头栏 */}
          <header data-desktop-drag-region="" className="nowen-center-header flex flex-wrap items-center justify-between gap-4 pb-5">
            <div className="flex min-w-0 items-center gap-3.5">
              <motion.div
                whileHover={reducedMotion ? undefined : { rotate: [-6, 10, -4, 0], scale: 1.07 }}
                transition={{ duration: 0.45 }}
                className="nowen-center-emblem flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-400/22 via-orange-400/14 to-yellow-400/18 text-amber-600 ring-1 ring-amber-400/30 dark:from-amber-400/22 dark:via-orange-400/14 dark:to-amber-300/18 dark:text-amber-300 dark:ring-amber-300/25"
              >
                <Star size={22} className="fill-current" />
              </motion.div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="text-xl font-semibold tracking-tight text-tx-primary">
                    {t("sidebar.favorites")}
                  </h1>
                  <motion.span
                    key={favorites.items.length}
                    initial={reducedMotion ? false : { scale: 0.85, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={MOTION_SPRING.snappy}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-mono text-xs font-medium tabular-nums",
                      favorites.items.length === 0
                        ? "bg-app-elevated text-tx-tertiary ring-1 ring-app-border"
                        : "bg-amber-500/12 text-amber-700 ring-1 ring-amber-500/20 dark:bg-amber-400/15 dark:text-amber-300 dark:ring-amber-400/25",
                    )}
                  >
                    <Sparkles size={11} aria-hidden="true" />
                    <span>{favorites.items.length}</span>
                  </motion.span>
                </div>
                <p className="mt-0.5 truncate text-xs text-tx-secondary">{subtitle}</p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={goToAllNotes}
                className="nowen-center-pill hidden h-9 items-center gap-1.5 rounded-xl border border-app-border bg-app-elevated/80 px-3 text-xs font-medium text-tx-secondary shadow-xs backdrop-blur-sm hover:border-accent-primary/35 hover:bg-app-hover hover:text-tx-primary sm:inline-flex"
              >
                <FileText size={14} />
                <span>{t("sidebar.allNotes")}</span>
              </button>
              <motion.button
                type="button"
                whileHover={reducedMotion ? undefined : { scale: 1.03 }}
                whileTap={reducedMotion ? undefined : { scale: 0.95 }}
                disabled={favorites.busy || favorites.loading}
                onClick={() => void favorites.reload()}
                aria-label={t("favoritesCenter.refresh")}
                title={t("favoritesCenter.refresh")}
                className="group inline-flex h-9 w-9 items-center justify-center rounded-xl border border-app-border bg-app-elevated/80 text-tx-secondary shadow-xs backdrop-blur-sm transition-colors hover:border-accent-primary/35 hover:bg-app-hover hover:text-tx-primary disabled:cursor-not-allowed disabled:opacity-40"
              >
                <RefreshCw
                  size={15}
                  className={favorites.loading ? "animate-spin" : "transition-transform duration-300 group-hover:rotate-90"}
                />
              </motion.button>
            </div>
          </header>

          {/* 移动端旧版收藏迁移提示条（仅存在旧版记录时显示） */}
          <div className="mb-4 empty:mb-0 [&>section]:rounded-2xl [&>section]:border">
            <LegacyFavoritesNotice
              scope={`${getOfflineQueueStorageKey()}|${workspaceId}`}
              refreshToken={refreshToken}
              onAdded={() => {
                void favorites.reload();
                actions.refreshNotes();
              }}
            />
          </div>

          {/* 玻璃控制胶囊卡：滑动分类 + 搜索 + 排序/视图/批量操作 */}
          <section className="mb-5 space-y-3 rounded-2xl border border-app-border bg-app-elevated/75 p-3.5 shadow-xs backdrop-blur-md md:p-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              {/* 液态滑动分类栏 */}
              <div
                className="inline-flex flex-wrap items-center gap-1 rounded-xl bg-app-bg/80 p-1 ring-1 ring-app-border/70"
                role="tablist"
                aria-label={t("favoritesCenter.types")}
              >
                {filterTabs.map((tab) => {
                  const active = activeFilter === tab;
                  const count = counts[tab];
                  return (
                    <button
                      key={tab}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setFilter(tab)}
                      className={cn(
                        "relative inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors",
                        active ? "text-accent-primary" : "text-tx-secondary hover:text-tx-primary",
                      )}
                    >
                      {active && (
                        <motion.span
                          layoutId="favorites-filter-pill"
                          transition={MOTION_SPRING.snappy}
                          className="absolute inset-0 rounded-lg bg-app-elevated shadow-xs ring-1 ring-accent-primary/20"
                        />
                      )}
                      <span className="relative z-10">{t(`favoritesCenter.filter.${tab}`)}</span>
                      {count > 0 && (
                        <span
                          className={cn(
                            "relative z-10 rounded-full px-1.5 py-0.2 font-mono text-[11px] tabular-nums",
                            active ? "bg-accent-primary/12 text-accent-primary" : "bg-app-hover text-tx-tertiary",
                          )}
                        >
                          {count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* 圆润搜索框 */}
              <label className="group flex w-full items-center gap-2 rounded-xl border border-app-border bg-app-bg/80 px-3.5 py-2 text-tx-tertiary transition-all focus-within:border-accent-primary/50 focus-within:bg-app-elevated focus-within:ring-2 focus-within:ring-accent-primary/15 lg:max-w-xs">
                <Search size={15} className="shrink-0 transition-colors group-focus-within:text-accent-primary" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && query) {
                      event.stopPropagation();
                      setQuery("");
                    }
                  }}
                  placeholder={t("favoritesCenter.searchPlaceholder")}
                  aria-label={t("favoritesCenter.search")}
                  className="min-w-0 flex-1 bg-transparent text-sm text-tx-primary placeholder:text-tx-tertiary outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label={t("favoritesCenter.clearSearch")}
                    className="rounded-full p-0.5 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary"
                  >
                    <X size={13} />
                  </button>
                )}
              </label>
            </div>

            {/* 第二行：全选/批量取消收藏 + 排序与视图切换 */}
            <div className="flex min-h-[34px] flex-wrap items-center justify-between gap-2.5 border-t border-app-border/60 pt-2.5 text-sm">
              <div className="flex flex-wrap items-center gap-3">
                <label
                  className={cn(
                    "inline-flex select-none items-center gap-2 text-xs font-medium",
                    disabled || !visibleItems.length
                      ? "cursor-not-allowed text-tx-tertiary"
                      : "cursor-pointer text-tx-secondary hover:text-tx-primary",
                  )}
                >
                  <input
                    type="checkbox"
                    disabled={disabled || !visibleItems.length}
                    checked={allVisibleSelected}
                    onChange={(event) => toggleSelectAllVisible(event.target.checked)}
                    className="h-4 w-4 rounded accent-accent-primary"
                  />
                  <span>{t("favoritesCenter.selectAll")}</span>
                </label>

                <AnimatePresence mode="popLayout">
                  {selectedItems.length > 0 && (
                    <motion.div
                      key="favorites-batch-bar"
                      initial={reducedMotion ? false : { opacity: 0, y: -4, scale: 0.96 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={reducedMotion ? undefined : { opacity: 0, y: -4, scale: 0.96 }}
                      transition={MOTION_SPRING.snappy}
                      className="flex flex-wrap items-center gap-2 rounded-xl bg-amber-500/10 px-2.5 py-1 ring-1 ring-amber-500/25"
                    >
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-300">
                        <Check size={13} aria-hidden="true" />
                        {t("favoritesCenter.selected", { count: selectedItems.length })}
                      </span>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => void handleUnfavorite(selectedItems, true)}
                        className="inline-flex items-center gap-1 rounded-lg bg-app-elevated px-2.5 py-1 text-xs font-medium text-tx-primary shadow-xs ring-1 ring-app-border transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-700 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:text-amber-300"
                      >
                        <StarOff size={13} />
                        <span>{t("favoritesCenter.batchUnfavorite")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedKeys([])}
                        aria-label={t("favoritesCenter.clearSelection")}
                        className="rounded-lg p-1 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary"
                      >
                        <X size={13} />
                      </button>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              <div className="ml-auto flex items-center gap-2">
                <select
                  value={sort}
                  onChange={(event) => handleSortChange(event.target.value as FavoriteSort)}
                  aria-label={t("favoritesCenter.sortLabel")}
                  className="h-8 rounded-lg border border-app-border bg-app-bg/80 px-2.5 text-xs font-medium text-tx-secondary outline-none transition-colors hover:border-accent-primary/40 hover:text-tx-primary focus:border-accent-primary"
                >
                  {SORT_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {t(`favoritesCenter.sort.${option}`)}
                    </option>
                  ))}
                </select>

                <div
                  className="inline-flex items-center rounded-lg border border-app-border bg-app-bg/80 p-0.5"
                  role="group"
                  aria-label={t("favoritesCenter.viewMode")}
                >
                  <button
                    type="button"
                    aria-label={t("favoritesCenter.gridView")}
                    aria-pressed={layout === "grid"}
                    onClick={() => handleLayoutChange("grid")}
                    className={cn(
                      "inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors",
                      layout === "grid"
                        ? "bg-app-elevated text-accent-primary shadow-xs"
                        : "text-tx-tertiary hover:text-tx-primary",
                    )}
                  >
                    <LayoutGrid size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label={t("favoritesCenter.listView")}
                    aria-pressed={layout === "list"}
                    onClick={() => handleLayoutChange("list")}
                    className={cn(
                      "inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors",
                      layout === "list"
                        ? "bg-app-elevated text-accent-primary shadow-xs"
                        : "text-tx-tertiary hover:text-tx-primary",
                    )}
                  >
                    <List size={14} />
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* 主内容区域 */}
          <div className="flex-1">
            {favorites.error !== null ? (
              <motion.div
                role="alert"
                initial={reducedMotion ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                className="mx-auto my-8 max-w-md rounded-2xl border border-accent-danger/25 bg-accent-danger/5 p-6 text-center"
              >
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-danger/12 text-accent-danger">
                  <Star size={22} />
                </div>
                <p className="font-medium text-accent-danger">{t("favoritesCenter.loadFailed")}</p>
                <p className="mt-1 text-sm text-tx-secondary">{favorites.error}</p>
                <button
                  type="button"
                  onClick={() => void favorites.reload()}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-app-border bg-app-elevated px-4 py-2 text-sm font-medium text-tx-primary shadow-xs transition-colors hover:bg-app-hover"
                >
                  <RefreshCw size={14} />
                  <span>{t("favoritesCenter.retry")}</span>
                </button>
              </motion.div>
            ) : favorites.loading ? (
              <div
                role="status"
                className={
                  layout === "grid"
                    ? "grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
                    : "space-y-2.5"
                }
              >
                <p className="sr-only">{t("common.loading")}</p>
                {[0, 1, 2, 3, 4, 5].map((index) => (
                  <div
                    key={index}
                    className={cn(
                      "rounded-2xl border border-app-border/70 bg-app-elevated/60 animate-pulse",
                      layout === "grid" ? "h-44 p-4" : "flex items-center gap-3.5 px-4 py-3.5",
                    )}
                  >
                    {layout === "grid" ? (
                      <div className="flex h-full flex-col justify-between">
                        <div className="flex items-center gap-3">
                          <div className="h-10 w-10 rounded-xl bg-app-hover" />
                          <div className="flex-1 space-y-2">
                            <div className="h-4 w-2/3 rounded bg-app-hover" />
                            <div className="h-3 w-1/3 rounded bg-app-hover" />
                          </div>
                        </div>
                        <div className="space-y-2">
                          <div className="h-3 w-full rounded bg-app-hover" />
                          <div className="h-3 w-4/5 rounded bg-app-hover" />
                        </div>
                        <div className="h-3 w-1/2 rounded bg-app-hover" />
                      </div>
                    ) : (
                      <>
                        <div className="h-4 w-4 rounded bg-app-hover" />
                        <div className="h-10 w-10 rounded-xl bg-app-hover" />
                        <div className="flex-1 space-y-2">
                          <div className="h-4 w-1/3 rounded bg-app-hover" />
                          <div className="h-3 w-1/2 rounded bg-app-hover" />
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
            ) : visibleItems.length === 0 ? (
              <motion.div
                initial={reducedMotion ? false : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.35, ease: MOTION_EASE.enter }}
                className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-app-border/80 bg-app-elevated/40 px-6 py-14 text-center"
              >
                <PlayfulFavoritesScene
                  isSearchEmpty={favorites.items.length > 0}
                  onBoop={() => setBoopHint((prev) => !prev)}
                />
                <p className="text-base font-semibold text-tx-primary">
                  {t(favorites.items.length > 0 ? "favoritesCenter.noMatches" : "favoritesCenter.emptyState")}
                </p>
                <p className="mt-1.5 max-w-md text-xs leading-relaxed text-tx-secondary">
                  {emptySubcopy}
                </p>
                {favorites.items.length > 0 && (activeFilter !== "all" || query.trim()) ? (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="nowen-center-pill mt-4 inline-flex items-center gap-1.5 rounded-xl border border-app-border bg-app-elevated px-3.5 py-2 text-xs font-medium text-tx-primary shadow-xs hover:border-accent-primary/40 hover:text-accent-primary"
                  >
                    <RotateCcw size={13} />
                    <span>{t("favoritesCenter.resetFilters")}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={goToAllNotes}
                    className="nowen-center-pill mt-4 inline-flex items-center gap-1.5 rounded-xl bg-accent-primary px-4 py-2 text-xs font-medium text-white shadow-xs hover:bg-accent-primary/90"
                  >
                    <FileText size={13} />
                    <span>{t("favoritesCenter.browseAllNotes")}</span>
                  </button>
                )}
              </motion.div>
            ) : layout === "grid" ? (
              <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {visibleItems.map((item, index) => {
                  const meta = KIND_META[item.kind];
                  const isChecked = selectedKeys.includes(item.key);
                  const typeBadge = getTypeBadgeLabel(item);

                  return (
                    <motion.li
                      key={item.key}
                      initial={reducedMotion ? false : { opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        duration: 0.22,
                        delay: reducedMotion ? 0 : staggerDelay(index, 0.025, 12),
                        ease: MOTION_EASE.enter,
                      }}
                      className={cn(
                        "nowen-center-card group relative flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-app-elevated/90 shadow-xs",
                        isChecked
                          ? "border-amber-500/50 bg-amber-500/[0.04] ring-1 ring-amber-500/20"
                          : "border-app-border",
                      )}
                    >
                      {/* 顶部柔和类型微光条 */}
                      <div
                        aria-hidden="true"
                        className={cn("h-1 w-full bg-gradient-to-r", meta.accentBar)}
                      />

                      <div className="flex flex-1 flex-col p-4">
                        {/* 卡片头部：图标井 + 类型/状态徽标 + 右上角操作 */}
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <input
                              type="checkbox"
                              disabled={disabled}
                              checked={isChecked}
                              aria-label={t("favoritesCenter.selectItem", { title: item.title })}
                              onChange={() => toggleSelectItem(item.key)}
                              className={cn(
                                "h-4 w-4 shrink-0 rounded accent-accent-primary transition-opacity",
                                isChecked
                                  ? "opacity-100"
                                  : "opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100",
                              )}
                            />
                            <div
                              className={cn(
                                "nowen-center-tilt flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
                                meta.wellClass,
                              )}
                            >
                              <FavoriteKindIcon item={item} size={19} />
                            </div>
                            <div className="flex min-w-0 flex-wrap items-center gap-1">
                              <span className={cn("inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium", meta.chipClass)}>
                                {typeBadge}
                              </span>
                              {item.isTemplate && (
                                <span className="inline-flex items-center rounded-md bg-accent-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-accent-primary">
                                  {t("diagram.templates.badge")}
                                </span>
                              )}
                              {item.isPinned && (
                                <span
                                  className="inline-flex items-center rounded-md bg-accent-primary/10 p-1 text-accent-primary"
                                  title={t("favoritesCenter.pinned")}
                                >
                                  <Pin size={11} />
                                </span>
                              )}
                              {item.isLocked && (
                                <span
                                  className="inline-flex items-center gap-0.5 rounded-md bg-amber-500/12 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-400/15 dark:text-amber-300"
                                  title={t("favoritesCenter.encryptedBadge")}
                                >
                                  <Lock size={11} />
                                  <span>{t("favoritesCenter.encryptedBadge")}</span>
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {item.source === "note" && (
                              <button
                                type="button"
                                onClick={() => revealInTree(item)}
                                title={t("favoritesCenter.revealInTree")}
                                aria-label={t("favoritesCenter.revealItemInTree", { title: item.title })}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-tx-tertiary opacity-100 transition-colors hover:bg-app-hover hover:text-accent-primary md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                              >
                                <FolderSearch size={14} />
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={disabled}
                              onClick={() => void handleUnfavorite([item])}
                              title={t("favoritesCenter.unfavorite")}
                              aria-label={t("favoritesCenter.unfavoriteItem", { title: item.title })}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-amber-500 transition-transform hover:scale-110 hover:bg-amber-500/12 active:scale-95 disabled:opacity-40 dark:text-amber-400"
                            >
                              <Star size={16} className="fill-current" />
                            </button>
                          </div>
                        </div>

                        {/* 可点击打开主体区域 */}
                        <button
                          type="button"
                          onClick={() => openFavorite(item)}
                          className="mt-3 flex flex-1 flex-col text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-primary rounded-lg"
                        >
                          <div className="flex items-center gap-1.5 min-w-0 w-full">
                            <NoteColorMarkDot
                              value={item.colorMark}
                              title={item.colorMark ? t(`note.colorMark.${item.colorMark}`) : undefined}
                            />
                            <h2
                              className="line-clamp-1 break-all text-sm font-semibold text-tx-primary transition-colors group-hover:text-accent-primary"
                              title={item.title}
                            >
                              {item.title}
                            </h2>
                          </div>

                          <p className="mt-1.5 line-clamp-2 min-h-[2.5rem] break-words text-xs leading-5 text-tx-secondary">
                            {item.isLocked
                              ? t("favoritesCenter.encryptedHint")
                              : item.preview || (
                                item.source === "mindmap"
                                  ? t("favoritesCenter.mindmapCardHint")
                                  : t("favoritesCenter.noPreview")
                              )}
                          </p>

                          {/* 底部路径 + 时间 + 轻探打开箭头 */}
                          <div className="mt-3.5 flex w-full items-center gap-2 border-t border-app-border/60 pt-2.5 text-[11px] text-tx-tertiary">
                            <span className="flex min-w-0 flex-1 items-center gap-1" title={item.path}>
                              <Folder size={11} className="shrink-0" />
                              <span className="truncate">{item.path}</span>
                            </span>
                            {isWorkspaceScope && item.creatorName && (
                              <span
                                className="inline-flex shrink-0 items-center gap-0.5"
                                title={t("common.createdBy", { name: item.creatorName })}
                              >
                                <UserIcon size={11} />
                              </span>
                            )}
                            <span className="inline-flex shrink-0 items-center gap-1 font-mono tabular-nums" title={item.updatedAt}>
                              <Clock size={11} />
                              <span>{formatTime(item.updatedAt, t)}</span>
                            </span>
                            <ArrowUpRight
                              size={13}
                              aria-hidden="true"
                              className="nowen-center-nudge shrink-0 text-tx-tertiary group-hover:text-accent-primary"
                            />
                          </div>
                        </button>
                      </div>
                    </motion.li>
                  );
                })}
              </ul>
            ) : (
              <ul className="space-y-2.5">
                {visibleItems.map((item, index) => {
                  const meta = KIND_META[item.kind];
                  const isChecked = selectedKeys.includes(item.key);
                  const typeBadge = getTypeBadgeLabel(item);

                  return (
                    <motion.li
                      key={item.key}
                      initial={reducedMotion ? false : { opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        duration: 0.2,
                        delay: reducedMotion ? 0 : staggerDelay(index, 0.02, 10),
                        ease: MOTION_EASE.enter,
                      }}
                      className={cn(
                        "nowen-center-card group flex min-w-0 flex-wrap items-center gap-3 rounded-2xl border bg-app-elevated/90 px-3.5 py-3 shadow-xs md:px-4",
                        isChecked
                          ? "border-amber-500/50 bg-amber-500/[0.04]"
                          : "border-app-border",
                      )}
                    >
                      <input
                        type="checkbox"
                        disabled={disabled}
                        checked={isChecked}
                        aria-label={t("favoritesCenter.selectItem", { title: item.title })}
                        onChange={() => toggleSelectItem(item.key)}
                        className="h-4 w-4 shrink-0 rounded accent-accent-primary"
                      />

                      <div
                        className={cn(
                          "nowen-center-tilt flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
                          meta.wellClass,
                        )}
                      >
                        <FavoriteKindIcon item={item} size={19} />
                      </div>

                      <button
                        type="button"
                        onClick={() => openFavorite(item)}
                        className="min-w-0 flex-1 basis-52 text-left rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-primary"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <NoteColorMarkDot
                            value={item.colorMark}
                            title={item.colorMark ? t(`note.colorMark.${item.colorMark}`) : undefined}
                          />
                          <span
                            className="truncate text-sm font-medium text-tx-primary transition-colors group-hover:text-accent-primary"
                            title={item.title}
                          >
                            {item.title}
                          </span>
                          <span className={cn("inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium", meta.chipClass)}>
                            {typeBadge}
                          </span>
                          {item.isPinned && (
                            <Pin size={12} className="shrink-0 text-accent-primary" aria-label={t("favoritesCenter.pinned")} />
                          )}
                          {item.isLocked && (
                            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-amber-500/12 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-400/15 dark:text-amber-300">
                              <Lock size={11} />
                              <span>{t("favoritesCenter.encryptedBadge")}</span>
                            </span>
                          )}
                        </div>
                        {!item.isLocked && item.preview && (
                          <p className="mt-0.5 line-clamp-1 text-xs text-tx-secondary">{item.preview}</p>
                        )}
                        {item.isLocked && (
                          <p className="mt-0.5 text-xs text-tx-tertiary">{t("favoritesCenter.encryptedHint")}</p>
                        )}
                        <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-tx-tertiary">
                          <span className="inline-flex max-w-full items-center gap-1 truncate" title={item.path}>
                            <Folder size={11} className="shrink-0" />
                            <span className="truncate">{item.path}</span>
                          </span>
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums" title={item.updatedAt}>
                            <Clock size={11} />
                            <span>{formatTime(item.updatedAt, t)}</span>
                          </span>
                          {isWorkspaceScope && item.creatorName && (
                            <span className="inline-flex items-center gap-1">
                              <UserIcon size={11} />
                              <span>{item.creatorName}</span>
                            </span>
                          )}
                        </div>
                      </button>

                      <div className="ml-auto flex shrink-0 items-center gap-1.5">
                        {item.source === "note" && (
                          <button
                            type="button"
                            onClick={() => revealInTree(item)}
                            title={t("favoritesCenter.revealInTree")}
                            aria-label={t("favoritesCenter.revealItemInTree", { title: item.title })}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-transparent text-tx-tertiary transition-colors hover:border-app-border hover:bg-app-hover hover:text-accent-primary"
                          >
                            <FolderSearch size={14} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openFavorite(item)}
                          className="inline-flex h-8 items-center gap-1 rounded-xl border border-app-border bg-app-bg/70 px-3 text-xs font-medium text-tx-primary transition-colors hover:border-accent-primary/40 hover:bg-accent-primary/10 hover:text-accent-primary"
                        >
                          <span>{t("favoritesCenter.open")}</span>
                          <ArrowUpRight size={13} className="nowen-center-nudge" />
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => void handleUnfavorite([item])}
                          title={t("favoritesCenter.unfavorite")}
                          aria-label={t("favoritesCenter.unfavoriteItem", { title: item.title })}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-amber-500/25 bg-amber-500/8 text-amber-500 transition-colors hover:border-amber-500/45 hover:bg-amber-500/15 disabled:opacity-40 dark:text-amber-400"
                        >
                          <Star size={14} className="fill-current" />
                        </button>
                      </div>
                    </motion.li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
