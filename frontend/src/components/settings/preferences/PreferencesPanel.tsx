import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import { AppWindow, Bot, Globe, PanelLeft, PenLine, Search, Settings2, ShieldCheck, Sparkles, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useUserPreferences, type UserPreferences } from "@/hooks/useUserPreferences";
import { useEditorExperiencePrefs, type SelectionMenuStyle } from "@/lib/editorExperiencePreferences";
import { isAndroidNativeRuntime, isMobileLocalMode } from "@/lib/mobileLocalMode";
import { isMobileSyncEnabled } from "@/lib/mobileSyncStatus";
import { useAIConnectionAvailable } from "@/lib/aiConnection";
import { NAVIGATION_MODULE_IDS, TASK_CENTER_OPTIONAL_MODULE_IDS } from "@/lib/navigationVisibility";
import { formatTimeZonePreview, getTimeZoneSelectOptions } from "@/lib/timeZones";
import { NavigationModulesGroup, TaskCenterModulesGroup } from "./NavigationModuleSettings";
import { NavigationPresets, type NavigationPresetUndo } from "./NavigationPresets";
import {
  navigationModuleAnchor,
  taskCenterModuleAnchor,
  useNavigationModuleLabels,
  useTaskCenterModuleLabels,
} from "./navigationModules";
import {
  CategoryTile,
  DisclosureRow,
  LinkRow,
  PreferenceGroup,
  PreferenceSubSectionLabel,
  SegmentedRow,
  SelectRow,
  SubpageHeader,
  SwitchRow,
  type ChoiceOption,
  type PreferenceScope,
} from "./PreferenceControls";
import {
  searchPreferences,
  type PreferenceDisclosure,
  type PreferenceSearchEntry,
  type PreferencesPage,
  type RelatedSettingsTab,
} from "./preferenceSearch";
import { revealSettingsTarget } from "./revealSettingsTarget";
import { useDesktopMenuBarPreference, useDeviceLayoutPreferences, useLayoutSurface } from "./useDeviceLayoutPreferences";

export interface PreferencesPanelNavigationRequest {
  page: PreferencesPage;
  reveal?: string;
  nonce: number;
}

export interface PreferencesPanelProps {
  isAdmin: boolean;
  /** Labels of the settings tabs that now hold options moved out of this page. */
  relatedTabLabels: Record<RelatedSettingsTab, string>;
  onOpenRelatedSetting: (tab: RelatedSettingsTab, section: string) => void;
  initialRequest?: PreferencesPanelNavigationRequest | null;
}

function useItemCopy() {
  const { t } = useTranslation();
  const item = (title: string, description: string, keywords: string) => ({ title, description, keywords });
  return {
    enableNoteTabs: item(
      t("preferences.items.enableNoteTabs.title"),
      t("preferences.items.enableNoteTabs.description"),
      t("preferences.items.enableNoteTabs.keywords"),
    ),
    markdownDefaultViewMode: item(
      t("preferences.items.markdownDefaultViewMode.title"),
      t("preferences.items.markdownDefaultViewMode.description"),
      t("preferences.items.markdownDefaultViewMode.keywords"),
    ),
    remoteImagePasteMode: item(
      t("preferences.items.remoteImagePasteMode.title"),
      t("preferences.items.remoteImagePasteMode.description"),
      t("preferences.items.remoteImagePasteMode.keywords"),
    ),
    outlineDefaultOpen: item(
      t("preferences.items.outlineDefaultOpen.title"),
      t("preferences.items.outlineDefaultOpen.description"),
      t("preferences.items.outlineDefaultOpen.keywords"),
    ),
    codeBlockWordWrap: item(
      t("preferences.items.codeBlockWordWrap.title"),
      t("preferences.items.codeBlockWordWrap.description"),
      t("preferences.items.codeBlockWordWrap.keywords"),
    ),
    codeBlockCollapseMode: item(
      t("preferences.items.codeBlockCollapseMode.title"),
      t("preferences.items.codeBlockCollapseMode.description"),
      t("preferences.items.codeBlockCollapseMode.keywords"),
    ),
    lockOnOpen: item(
      t("preferences.items.lockOnOpen.title"),
      t("preferences.items.lockOnOpen.description"),
      t("preferences.items.lockOnOpen.keywords"),
    ),
    showTemplateManagement: item(
      t("preferences.items.showTemplateManagement.title"),
      t("preferences.items.showTemplateManagement.description"),
      t("preferences.items.showTemplateManagement.keywords"),
    ),
    noteTitleAsAppTitle: item(
      t("preferences.items.noteTitleAsAppTitle.title"),
      t("preferences.items.noteTitleAsAppTitle.description"),
      t("preferences.items.noteTitleAsAppTitle.keywords"),
    ),
    showNoteListDividers: item(
      t("preferences.items.showNoteListDividers.title"),
      t("preferences.items.showNoteListDividers.description"),
      t("preferences.items.showNoteListDividers.keywords"),
    ),
    timeZone: item(
      t("preferences.items.timeZone.title"),
      t("preferences.items.timeZone.description"),
      t("preferences.items.timeZone.keywords"),
    ),
    mobileLiteMode: item(
      t("preferences.items.mobileLiteMode.title"),
      t("preferences.items.mobileLiteMode.description"),
      t("preferences.items.mobileLiteMode.keywords"),
    ),
    mobileRailHidden: item(
      t("preferences.items.mobileRailHidden.title"),
      t("preferences.items.mobileRailHidden.description"),
      t("preferences.items.mobileRailHidden.keywords"),
    ),
    mobileKnowledgeTreeMode: item(
      t("preferences.items.mobileKnowledgeTreeMode.title"),
      t("preferences.items.mobileKnowledgeTreeMode.description"),
      t("preferences.items.mobileKnowledgeTreeMode.keywords"),
    ),
    mobileKnowledgeTreeCompact: item(
      t("preferences.items.mobileKnowledgeTreeCompact.title"),
      t("preferences.items.mobileKnowledgeTreeCompact.description"),
      t("preferences.items.mobileKnowledgeTreeCompact.keywords"),
    ),
    desktopKnowledgeTreeMode: item(
      t("preferences.items.desktopKnowledgeTreeMode.title"),
      t("preferences.items.desktopKnowledgeTreeMode.description"),
      t("preferences.items.desktopKnowledgeTreeMode.keywords"),
    ),
    desktopHideMenuBar: item(
      t("settings.hideDesktopMenuBar"),
      t("settings.hideDesktopMenuBarDesc"),
      t("preferences.items.desktopHideMenuBar.keywords"),
    ),
    journalPrivacy: item(
      t("settings.journalPrivacyTitle"),
      t("preferences.items.journalPrivacy.description"),
      t("preferences.items.journalPrivacy.keywords"),
    ),
    aiMemoryArchive: item(
      t("aiMemory.title"),
      t("preferences.items.aiMemoryArchive.description"),
      t("preferences.items.aiMemoryArchive.keywords"),
    ),
    webUi: item(
      t("preferences.items.webUi.title"),
      t("preferences.items.webUi.description"),
      t("preferences.items.webUi.keywords"),
    ),
  };
}

type Transition = { reveal?: string; focus?: string };

export default function PreferencesPanel({ isAdmin, relatedTabLabels, onOpenRelatedSetting, initialRequest }: PreferencesPanelProps) {
  const { t, i18n } = useTranslation();
  const activeLocale = i18n?.resolvedLanguage || i18n?.language || "zh-CN";
  const { prefs, setPref } = useUserPreferences();
  const { prefs: editorExp, updatePrefs: updateEditorExp, applyToolbarPreset } = useEditorExperiencePrefs();
  const copy = useItemCopy();
  const surface = useLayoutSurface();
  const device = useDeviceLayoutPreferences();
  const menuBar = useDesktopMenuBarPreference();
  const navigationLabels = useNavigationModuleLabels();
  const aiAvailable = useAIConnectionAvailable();
  const localMode = isMobileLocalMode();
  const navigationModules = NAVIGATION_MODULE_IDS.filter((id) => {
    if ((id === "ai-chat" || id === "ai-collaboration" || id === "ai-memory") && !aiAvailable) return false;
    if (localMode && (id === "issues" || id === "ai-memory" || id === "notifications" || id === "finance" || id === "apps")) return false;
    return true;
  });
  const taskCenterLabels = useTaskCenterModuleLabels();

  // Mirrors useUserPreferences: Android uploads account preferences only while sync is on.
  const syncOff = !localMode && isAndroidNativeRuntime() && !isMobileSyncEnabled();
  const accountScope: PreferenceScope = localMode ? "device" : "account";
  // Security is not shown in device-only mode; the archive switch was never offered there either.
  const showJournalPrivacy = !localMode;
  const showAIMemory = isAdmin && !localMode;
  const showWebUi = isAdmin;
  const showAdvanced = showJournalPrivacy || showAIMemory || showWebUi;

  const [page, setPage] = useState<PreferencesPage>(() => initialRequest?.page ?? "home");
  const pageRef = useRef<PreferencesPage>(page);
  pageRef.current = page;
  const handledInitialNonce = useRef<number | null>(initialRequest?.nonce ?? null);
  const [query, setQuery] = useState("");
  const [editingMoreOpen, setEditingMoreOpen] = useState(false);
  const [taskCenterOpen, setTaskCenterOpen] = useState(false);
  const [presetUndo, setPresetUndo] = useState<NavigationPresetUndo | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const transition = useRef<Transition | null>(
    initialRequest?.reveal ? { reveal: initialRequest.reveal } : null,
  );
  const returnFocus = useRef<string | null>(null);
  const resultsId = useId();

  const categoryTitles = {
    navigation: t("preferences.categories.navigation.title"),
    editing: t("preferences.categories.editing.title"),
    layout: t("preferences.categories.layout.title"),
    advanced: t("preferences.categories.advanced.title"),
  };
  const deviceSectionTitle = surface === "mobile"
    ? t("preferences.sections.thisDeviceMobile")
    : t("preferences.sections.thisDeviceDesktop");

  const markdownModes: ChoiceOption<UserPreferences["markdownDefaultViewMode"]>[] = [
    { value: "source", label: t("markdown.view.source") },
    { value: "preview", label: t("markdown.view.preview") },
    { value: "split", label: t("markdown.view.split") },
  ];
  const pasteModes: ChoiceOption<UserPreferences["remoteImagePasteMode"]>[] = [
    { value: "localize", label: t("settings.remoteImagePasteMode_localize") },
    { value: "ask", label: t("settings.remoteImagePasteMode_ask") },
    { value: "keep-remote", label: t("settings.remoteImagePasteMode_keep-remote") },
  ];
  const collapseModes: ChoiceOption<UserPreferences["codeBlockCollapseMode"]>[] = [
    { value: "expanded", label: t("settings.codeBlockCollapseMode_expanded") },
    { value: "long", label: t("settings.codeBlockCollapseMode_long") },
    { value: "collapsed", label: t("settings.codeBlockCollapseMode_collapsed") },
  ];
  const timeZoneOptions = useMemo(
    () =>
      getTimeZoneSelectOptions({
        language: activeLocale,
        currentValue: prefs.timeZone,
        autoLabelPrefix: t("preferences.items.timeZone.autoLabel"),
      }),
    [activeLocale, prefs.timeZone, t],
  );
  const timeZonePreview = formatTimeZonePreview(prefs.timeZone, activeLocale);

  const navigate = (next: PreferencesPage, options: { reveal?: string; disclosure?: PreferenceDisclosure; from?: string } = {}) => {
    if (options.disclosure === "editingMore") setEditingMoreOpen(true);
    if (options.disclosure === "taskCenter") setTaskCenterOpen(true);
    returnFocus.current = options.from ?? null;
    transition.current = { reveal: options.reveal };
    setPage(next);
  };

  useEffect(() => {
    if (!initialRequest || handledInitialNonce.current === initialRequest.nonce) return;
    handledInitialNonce.current = initialRequest.nonce;
    setQuery("");
    if (initialRequest.page === pageRef.current) {
      if (initialRequest.reveal && rootRef.current) {
        return revealSettingsTarget(rootRef.current, `[data-preference-id="${initialRequest.reveal}"]`, { focus: true });
      }
      return;
    }
    navigate(initialRequest.page, { reveal: initialRequest.reveal });
  }, [initialRequest]);

  const goHome = () => {
    transition.current = { focus: returnFocus.current ?? undefined };
    returnFocus.current = null;
    setPage("home");
  };

  // Page changes keep keyboard focus and scroll position predictable.
  useEffect(() => {
    const root = rootRef.current;
    const pending = transition.current;
    transition.current = null;
    if (!root || !pending) return;
    if (pending.reveal) return revealSettingsTarget(root, `[data-preference-id="${pending.reveal}"]`, { focus: true });
    root.scrollIntoView?.({ block: "start" });
    const target = pending.focus === "search"
      ? searchRef.current
      : pending.focus
        ? root.querySelector<HTMLElement>(`[data-preference-id="${pending.focus}"]`)
        : headingRef.current;
    target?.focus({ preventScroll: true });
  }, [page]);

  const buildSearchEntries = (): PreferenceSearchEntry[] => {
    const navigationPath = [categoryTitles.navigation];
    const editingPath = [categoryTitles.editing];
    const editingMorePath = [categoryTitles.editing, t("preferences.moreOptions")];
    const generalPath = [categoryTitles.layout, t("preferences.sections.general")];
    const devicePath = [categoryTitles.layout, deviceSectionTitle];
    const onPage = (pageName: Exclude<PreferencesPage, "home">, disclosure?: PreferenceDisclosure) =>
      ({ kind: "page" as const, page: pageName, disclosure });
    const deviceEntries: PreferenceSearchEntry[] = surface === "mobile"
      ? [
        { id: "mobileLiteMode", ...copy.mobileLiteMode, path: devicePath, scope: "device", target: onPage("layout") },
        { id: "mobileRailHidden", ...copy.mobileRailHidden, path: devicePath, scope: "device", target: onPage("layout") },
        { id: "mobileKnowledgeTreeMode", ...copy.mobileKnowledgeTreeMode, path: devicePath, scope: "device", target: onPage("layout") },
        { id: "mobileKnowledgeTreeCompact", ...copy.mobileKnowledgeTreeCompact, path: devicePath, scope: "device", target: onPage("layout") },
      ]
      : [{ id: "desktopKnowledgeTreeMode", ...copy.desktopKnowledgeTreeMode, path: devicePath, scope: "device", target: onPage("layout") }];

    return [
      {
        id: "navigation-modules",
        title: t("preferences.sections.navigationModules"),
        description: t("preferences.categories.navigation.description"),
        keywords: t("preferences.items.navigation.keywords"),
        path: navigationPath,
        scope: accountScope,
        target: onPage("navigation"),
      },
      ...navigationModules.map((id): PreferenceSearchEntry => ({
        id: navigationModuleAnchor(id),
        title: navigationLabels[id],
        path: [...navigationPath, t("preferences.sections.navigationModules")],
        scope: accountScope,
        target: onPage("navigation"),
      })),
      {
        id: "task-center-modules",
        title: t("preferences.sections.taskCenter"),
        description: t("preferences.sections.taskCenterDescription"),
        keywords: t("preferences.items.taskCenter.keywords"),
        path: navigationPath,
        scope: accountScope,
        target: onPage("navigation", "taskCenter"),
      },
      ...TASK_CENTER_OPTIONAL_MODULE_IDS.map((id): PreferenceSearchEntry => ({
        id: taskCenterModuleAnchor(id),
        title: taskCenterLabels[id],
        path: [...navigationPath, t("preferences.sections.taskCenter")],
        scope: accountScope,
        target: onPage("navigation", "taskCenter"),
      })),
      { id: "markdownDefaultViewMode", ...copy.markdownDefaultViewMode, path: editingPath, scope: accountScope, target: onPage("editing") },
      { id: "remoteImagePasteMode", ...copy.remoteImagePasteMode, path: editingPath, scope: accountScope, target: onPage("editing") },
      { id: "enableNoteTabs", ...copy.enableNoteTabs, path: editingPath, scope: accountScope, target: onPage("editing") },
      { id: "outlineDefaultOpen", ...copy.outlineDefaultOpen, path: editingPath, scope: accountScope, target: onPage("editing") },
      { id: "codeBlockWordWrap", ...copy.codeBlockWordWrap, path: editingMorePath, scope: accountScope, target: onPage("editing", "editingMore") },
      { id: "codeBlockCollapseMode", ...copy.codeBlockCollapseMode, path: editingMorePath, scope: accountScope, target: onPage("editing", "editingMore") },
      { id: "lockOnOpen", ...copy.lockOnOpen, path: editingMorePath, scope: accountScope, target: onPage("editing", "editingMore") },
      { id: "showTemplateManagement", ...copy.showTemplateManagement, path: generalPath, scope: accountScope, target: onPage("layout") },
      { id: "noteTitleAsAppTitle", ...copy.noteTitleAsAppTitle, path: generalPath, scope: accountScope, target: onPage("layout") },
      { id: "showNoteListDividers", ...copy.showNoteListDividers, path: generalPath, scope: accountScope, target: onPage("layout") },
      { id: "timeZone", ...copy.timeZone, path: generalPath, scope: accountScope, target: onPage("layout") },
      ...deviceEntries,
      ...(menuBar.supported
        ? [{ id: "desktopHideMenuBar", ...copy.desktopHideMenuBar, path: devicePath, scope: "device" as const, target: onPage("layout") }]
        : []),
      ...(showJournalPrivacy
        ? [{ id: "journal-privacy", ...copy.journalPrivacy, path: [relatedTabLabels.security], scope: accountScope, target: { kind: "tab" as const, tab: "security" as const, section: "journal-privacy" } }]
        : []),
      ...(showAIMemory
        ? [{ id: "ai-memory-archive", ...copy.aiMemoryArchive, path: [relatedTabLabels.ai], scope: "admin" as const, target: { kind: "tab" as const, tab: "ai" as const, section: "ai-memory-archive" } }]
        : []),
      ...(showWebUi
        ? [{ id: "web-ui-access", ...copy.webUi, path: [relatedTabLabels.users], scope: "admin" as const, target: { kind: "tab" as const, tab: "users" as const, section: "web-ui-access" } }]
        : []),
    ];
  };

  const trimmedQuery = query.trim();
  const results = trimmedQuery ? searchPreferences(buildSearchEntries(), trimmedQuery) : [];

  const openEntry = (entry: PreferenceSearchEntry) => {
    if (entry.target.kind === "tab") {
      onOpenRelatedSetting(entry.target.tab, entry.target.section);
      return;
    }
    navigate(entry.target.page, { reveal: entry.id, disclosure: entry.target.disclosure, from: "search" });
  };

  const resultButtons = () =>
    Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>("[data-preference-result]") ?? []);

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape" && query) {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
    } else if (event.key === "ArrowDown" && results.length > 0) {
      event.preventDefault();
      resultButtons()[0]?.focus();
    } else if (event.key === "Enter" && results.length > 0) {
      event.preventDefault();
      openEntry(results[0]);
    }
  };

  const handleResultKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const buttons = resultButtons();
    if (event.key === "ArrowDown") {
      event.preventDefault();
      buttons[Math.min(index + 1, buttons.length - 1)]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      (index === 0 ? searchRef.current : buttons[index - 1])?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      searchRef.current?.focus();
    }
  };

  const markdownRow = (
    <SegmentedRow
      anchorId="markdownDefaultViewMode"
      title={copy.markdownDefaultViewMode.title}
      description={copy.markdownDefaultViewMode.description}
      value={prefs.markdownDefaultViewMode}
      options={markdownModes}
      onChange={(value) => setPref("markdownDefaultViewMode", value)}
    />
  );
  const pasteRow = (
    <SelectRow
      anchorId="remoteImagePasteMode"
      title={copy.remoteImagePasteMode.title}
      description={copy.remoteImagePasteMode.description}
      value={prefs.remoteImagePasteMode}
      options={pasteModes}
      onChange={(value) => setPref("remoteImagePasteMode", value)}
    />
  );
  const noteTabsRow = (
    <SwitchRow
      anchorId="enableNoteTabs"
      title={copy.enableNoteTabs.title}
      description={copy.enableNoteTabs.description}
      checked={prefs.enableNoteTabs}
      onChange={(checked) => setPref("enableNoteTabs", checked)}
    />
  );

  const renderHome = () => (
    <>
      <header className="relative overflow-hidden rounded-2xl border border-app-border/80 bg-gradient-to-br from-sky-500/[0.08] via-app-elevated/90 to-indigo-500/[0.06] px-4 py-3.5 shadow-xs backdrop-blur-sm">
        <div className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full bg-sky-400/15 blur-2xl" />
        <div className="relative flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <motion.span
              whileHover={{ rotate: [0, -10, 10, -4, 0], scale: 1.08 }}
              transition={{ duration: 0.45 }}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-500/20 via-cyan-400/18 to-indigo-500/20 text-sky-600 shadow-xs ring-1 ring-sky-500/25 dark:text-sky-300"
            >
              <Settings2 size={17} aria-hidden="true" />
            </motion.span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h3 ref={headingRef} tabIndex={-1} className="text-sm font-bold tracking-tight text-tx-primary outline-none">
                  {t("preferences.title")}
                </h3>
                <Sparkles size={12} className="text-sky-500/80" aria-hidden="true" />
              </div>
              <p className="mt-0.5 text-xs text-tx-secondary">{t("preferences.description")}</p>
            </div>
          </div>

          <div className="relative w-full shrink-0 sm:w-48 sm:focus-within:w-60 sm:transition-all sm:duration-200">
            <Search size={13} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-tx-tertiary" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder={t("preferences.searchPlaceholder")}
              aria-label={t("preferences.searchLabel")}
              aria-controls={trimmedQuery ? resultsId : undefined}
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="search"
              data-preferences-search=""
              className="h-8 w-full rounded-full border border-app-border/80 bg-app-surface/90 pl-8 pr-8 text-xs text-tx-primary shadow-2xs outline-none transition-all placeholder:text-tx-tertiary hover:border-accent-primary/40 focus:border-accent-primary focus:bg-app-elevated focus:ring-2 focus:ring-accent-primary/15 [&::-webkit-search-cancel-button]:appearance-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
                aria-label={t("preferences.clearSearch")}
                className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/50"
              >
                <X size={12} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </header>
      <p className="sr-only" aria-live="polite">
        {trimmedQuery ? t("preferences.resultCount", { count: results.length }) : ""}
      </p>

      {(localMode || syncOff) && (
        <p role="note" className="rounded-2xl border border-amber-400/35 bg-amber-500/[0.08] px-3.5 py-2.5 text-xs leading-5 text-amber-800 dark:text-amber-200">
          {localMode ? t("preferences.localModeHint") : t("preferences.syncOffHint")}
        </p>
      )}

      {trimmedQuery ? (
        <div id={resultsId} data-preferences-results="">
          {results.length > 0 ? (
            <PreferenceGroup title={t("preferences.resultsLabel")}>
              {results.map((entry, index) => (
                <LinkRow
                  key={entry.id}
                  title={entry.title}
                  description={entry.path.join(" › ")}
                  scope={entry.scope}
                  onClick={() => openEntry(entry)}
                  onKeyDown={(event) => handleResultKeyDown(event, index)}
                  dataAttributes={{ "data-preference-result": entry.id }}
                />
              ))}
            </PreferenceGroup>
          ) : (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-app-border/80 bg-app-surface/50 px-4 py-10 text-center">
              <span className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-2xl bg-sky-500/10 text-sky-500 ring-1 ring-sky-500/20">
                <Search size={18} aria-hidden="true" />
              </span>
              <p className="text-xs font-medium text-tx-secondary">
                {t("preferences.noResults", { query: trimmedQuery })}
              </p>
            </div>
          )}
        </div>
      ) : (
        <>
          <NavigationPresets scope={accountScope} undo={presetUndo} onUndoChange={setPresetUndo} />

          <PreferenceGroup title={t("preferences.common")} scope={accountScope}>
            {noteTabsRow}
            {markdownRow}
            {pasteRow}
          </PreferenceGroup>

          <section className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <h4 className="text-xs font-semibold tracking-tight text-tx-secondary">{t("preferences.more")}</h4>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <CategoryTile
                anchorId="category-navigation"
                icon={PanelLeft}
                tone="sky"
                title={categoryTitles.navigation}
                description={t("preferences.categories.navigation.summary", {
                  visible: navigationModules.filter((id) => !prefs.hiddenNavigationModules.includes(id)).length,
                  total: navigationModules.length,
                })}
                trailing={t("preferences.manage")}
                onClick={() => navigate("navigation", { from: "category-navigation" })}
              />
              <CategoryTile
                anchorId="category-editing"
                icon={PenLine}
                tone="emerald"
                title={categoryTitles.editing}
                description={t("preferences.categories.editing.summary")}
                onClick={() => navigate("editing", { from: "category-editing" })}
              />
              <CategoryTile
                anchorId="category-layout"
                icon={AppWindow}
                tone="violet"
                title={categoryTitles.layout}
                description={t("preferences.categories.layout.summary")}
                onClick={() => navigate("layout", { from: "category-layout" })}
              />
              {showAdvanced && (
                <CategoryTile
                  anchorId="category-advanced"
                  icon={Settings2}
                  tone="amber"
                  title={categoryTitles.advanced}
                  description={t("preferences.categories.advanced.summary")}
                  onClick={() => navigate("advanced", { from: "category-advanced" })}
                />
              )}
            </div>
          </section>
        </>
      )}
    </>
  );

  const renderNavigation = () => (
    <>
      <SubpageHeader
        icon={PanelLeft}
        tone="sky"
        title={categoryTitles.navigation}
        description={t("preferences.categories.navigation.description")}
        scope={accountScope}
        onBack={goHome}
        headingRef={headingRef}
      />
      <NavigationModulesGroup modules={navigationModules} />
      <TaskCenterModulesGroup open={taskCenterOpen} onOpenChange={setTaskCenterOpen} />
    </>
  );

  const renderEditing = () => (
    <>
      <SubpageHeader
        icon={PenLine}
        tone="emerald"
        title={categoryTitles.editing}
        description={t("preferences.categories.editing.description")}
        scope={accountScope}
        onBack={goHome}
        headingRef={headingRef}
      />
      <PreferenceGroup>
        {markdownRow}
        {pasteRow}
        {noteTabsRow}
        <SwitchRow
          anchorId="outlineDefaultOpen"
          title={copy.outlineDefaultOpen.title}
          description={copy.outlineDefaultOpen.description}
          checked={prefs.outlineDefaultOpen}
          onChange={(checked) => setPref("outlineDefaultOpen", checked)}
        />
        <DisclosureRow
          anchorId="editing-more"
          title={t("preferences.moreOptions")}
          summary={t("preferences.editingMoreSummary")}
          open={editingMoreOpen}
          onOpenChange={setEditingMoreOpen}
        >
          <PreferenceSubSectionLabel>{t("preferences.codeAndProtection")}</PreferenceSubSectionLabel>
          <SwitchRow
            anchorId="codeBlockWordWrap"
            title={copy.codeBlockWordWrap.title}
            description={copy.codeBlockWordWrap.description}
            checked={prefs.codeBlockWordWrap}
            onChange={(checked) => setPref("codeBlockWordWrap", checked)}
          />
          <SelectRow
            anchorId="codeBlockCollapseMode"
            title={copy.codeBlockCollapseMode.title}
            description={copy.codeBlockCollapseMode.description}
            value={prefs.codeBlockCollapseMode}
            options={collapseModes}
            onChange={(value) => setPref("codeBlockCollapseMode", value)}
          />
          <SwitchRow
            anchorId="lockOnOpen"
            title={copy.lockOnOpen.title}
            description={copy.lockOnOpen.description}
            checked={prefs.lockOnOpen}
            onChange={(checked) => setPref("lockOnOpen", checked)}
          />
          <PreferenceSubSectionLabel>{t("preferences.toolbarAndEditing")}</PreferenceSubSectionLabel>
          <SwitchRow
            anchorId="showBlockHandle"
            title={t("editorExperience.showBlockHandle")}
            description={t("editorExperience.showBlockHandleDesc")}
            checked={editorExp.showBlockHandle}
            onChange={(checked) => updateEditorExp({ showBlockHandle: checked })}
          />
          <SwitchRow
            anchorId="enableEditorContextMenu"
            title={t("editorExperience.enableEditorContextMenu")}
            description={t("editorExperience.enableEditorContextMenuDesc")}
            checked={editorExp.enableEditorContextMenu}
            onChange={(checked) => updateEditorExp({ enableEditorContextMenu: checked })}
          />
          <SwitchRow
            anchorId="showImageBorder"
            title={t("editorExperience.showImageBorder")}
            description={t("editorExperience.showImageBorderDesc")}
            checked={editorExp.showImageBorder}
            onChange={(checked) => updateEditorExp({ showImageBorder: checked })}
          />
          <SegmentedRow<SelectionMenuStyle>
            anchorId="selectionMenuStyle"
            title={t("editorExperience.selectionMenuStyleTitle")}
            description={t("editorExperience.selectionMenuStyleDesc")}
            value={editorExp.selectionMenuStyle}
            options={[
              { value: "horizontal", label: t("editorExperience.menuStyle.horizontal") },
              { value: "vertical", label: t("editorExperience.menuStyle.vertical") },
            ]}
            onChange={(value) => updateEditorExp({ selectionMenuStyle: value })}
          />
          <SelectRow<"follow" | "top" | "bottom" | "custom">
            anchorId="selectionToolbarPosition"
            title={t("editorExperience.selectionToolbarPosition")}
            description={t("editorExperience.selectionToolbarPositionDesc")}
            value={typeof editorExp.selectionToolbarPosition === "object" ? "custom" : editorExp.selectionToolbarPosition}
            options={[
              { value: "follow", label: t("editorExperience.followSelection") },
              { value: "top", label: t("editorExperience.pinTop") },
              { value: "bottom", label: t("editorExperience.pinBottom") },
              ...(typeof editorExp.selectionToolbarPosition === "object"
                ? [{ value: "custom" as const, label: t("editorExperience.customPosition") }]
                : []),
            ]}
            onChange={(position) => {
              if (position !== "custom") updateEditorExp({ selectionToolbarPosition: position });
            }}
          />
          <SegmentedRow<"full" | "compact">
            anchorId="toolbarPreset"
            title={t("editorExperience.toolbarGroupsTitle")}
            description={t("editorExperience.toolbarPresetDesc")}
            value={editorExp.hiddenToolbarGroups.length > 0 ? "compact" : "full"}
            options={[
              { value: "full", label: t("editorExperience.presetFull") },
              { value: "compact", label: t("editorExperience.presetCompact") },
            ]}
            onChange={(value) => applyToolbarPreset(value)}
          />
          <LinkRow
            anchorId="ai-master-switch-link"
            icon={Bot}
            title={t("editorExperience.aiSettingsLinkTitle")}
            description={t("editorExperience.aiSettingsLinkDesc")}
            onClick={() => onOpenRelatedSetting("ai", "ai-reliable")}
          />
        </DisclosureRow>
      </PreferenceGroup>
    </>
  );

  const renderLayout = () => (
    <>
      <SubpageHeader
        icon={AppWindow}
        tone="violet"
        title={categoryTitles.layout}
        description={t("preferences.categories.layout.description")}
        onBack={goHome}
        headingRef={headingRef}
      />
      <PreferenceGroup title={t("preferences.sections.general")} scope={accountScope}>
        <SwitchRow
          anchorId="showTemplateManagement"
          title={copy.showTemplateManagement.title}
          description={copy.showTemplateManagement.description}
          checked={prefs.showTemplateManagement}
          onChange={(checked) => setPref("showTemplateManagement", checked)}
        />
        <SwitchRow
          anchorId="noteTitleAsAppTitle"
          title={copy.noteTitleAsAppTitle.title}
          description={copy.noteTitleAsAppTitle.description}
          checked={prefs.noteTitleAsAppTitle}
          onChange={(checked) => setPref("noteTitleAsAppTitle", checked)}
        />
        <SwitchRow
          anchorId="showNoteListDividers"
          title={copy.showNoteListDividers.title}
          description={copy.showNoteListDividers.description}
          checked={prefs.showNoteListDividers}
          onChange={(checked) => setPref("showNoteListDividers", checked)}
        />
        <SelectRow
          anchorId="timeZone"
          title={copy.timeZone.title}
          description={`${copy.timeZone.description} ${t("preferences.items.timeZone.currentPreview", {
            time: timeZonePreview.formattedTime,
            zone: timeZonePreview.effectiveTimeZone,
            offset: timeZonePreview.offsetLabel,
          })}`}
          value={prefs.timeZone}
          options={timeZoneOptions}
          onChange={(value) => setPref("timeZone", value)}
        />
      </PreferenceGroup>
      <PreferenceGroup title={deviceSectionTitle} scope="device">
        {surface === "mobile" ? (
          <>
            <SwitchRow
              anchorId="mobileLiteMode"
              title={copy.mobileLiteMode.title}
              description={copy.mobileLiteMode.description}
              checked={device.mobileLiteMode}
              onChange={device.setMobileLiteMode}
            />
            <SwitchRow
              anchorId="mobileRailHidden"
              title={copy.mobileRailHidden.title}
              description={copy.mobileRailHidden.description}
              checked={device.mobileRailHidden}
              onChange={device.setMobileRailHidden}
            />
            <SwitchRow
              anchorId="mobileKnowledgeTreeMode"
              title={copy.mobileKnowledgeTreeMode.title}
              description={copy.mobileKnowledgeTreeMode.description}
              checked={device.mobileTreeEnabled}
              onChange={device.setMobileTreeEnabled}
            />
            <SwitchRow
              anchorId="mobileKnowledgeTreeCompact"
              title={copy.mobileKnowledgeTreeCompact.title}
              description={copy.mobileKnowledgeTreeCompact.description}
              checked={device.mobileTreeCompact}
              onChange={device.setMobileTreeCompact}
            />
          </>
        ) : (
          <SwitchRow
            anchorId="desktopKnowledgeTreeMode"
            title={copy.desktopKnowledgeTreeMode.title}
            description={copy.desktopKnowledgeTreeMode.description}
            checked={device.desktopQuickBrowse}
            onChange={device.setDesktopQuickBrowse}
          />
        )}
        {menuBar.supported && (
          <SwitchRow
            anchorId="desktopHideMenuBar"
            title={copy.desktopHideMenuBar.title}
            description={copy.desktopHideMenuBar.description}
            checked={menuBar.hidden}
            busy={menuBar.saving}
            onChange={(checked) => void menuBar.setMenuBarHidden(checked)}
          />
        )}
      </PreferenceGroup>
    </>
  );

  const renderAdvanced = () => (
    <>
      <SubpageHeader
        icon={Settings2}
        tone="amber"
        title={categoryTitles.advanced}
        description={t("preferences.categories.advanced.description")}
        onBack={goHome}
        headingRef={headingRef}
      />
      {showJournalPrivacy && (
        <PreferenceGroup title={t("preferences.sections.privacy")}>
          <LinkRow
            anchorId="journal-privacy"
            icon={ShieldCheck}
            title={copy.journalPrivacy.title}
            description={copy.journalPrivacy.description}
            scope={accountScope}
            trailing={relatedTabLabels.security}
            onClick={() => onOpenRelatedSetting("security", "journal-privacy")}
          />
        </PreferenceGroup>
      )}
      {(showAIMemory || showWebUi) && (
        <PreferenceGroup title={t("preferences.sections.admin")}>
          {showAIMemory && (
            <LinkRow
              anchorId="ai-memory-archive"
              icon={Bot}
              title={copy.aiMemoryArchive.title}
              description={copy.aiMemoryArchive.description}
              scope="admin"
              trailing={relatedTabLabels.ai}
              onClick={() => onOpenRelatedSetting("ai", "ai-memory-archive")}
            />
          )}
          {showWebUi && (
            <LinkRow
              anchorId="web-ui-access"
              icon={Globe}
              title={copy.webUi.title}
              description={copy.webUi.description}
              scope="admin"
              trailing={relatedTabLabels.users}
              onClick={() => onOpenRelatedSetting("users", "web-ui-access")}
            />
          )}
        </PreferenceGroup>
      )}
    </>
  );

  return (
    <motion.div
      key={page}
      ref={rootRef}
      data-preferences-page={page}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
      className="space-y-4"
    >
      {page === "home" && renderHome()}
      {page === "navigation" && renderNavigation()}
      {page === "editing" && renderEditing()}
      {page === "layout" && renderLayout()}
      {page === "advanced" && renderAdvanced()}
    </motion.div>
  );
}
