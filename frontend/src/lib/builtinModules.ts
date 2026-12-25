import type { ComponentType } from "react";
import { ensureTranslationModule } from "@/i18n";
import {
  Archive, Bell, Blocks, BrainCircuit, CircleDot, Files, FolderOpen, Link2, ListTodo, NotebookPen, Sparkles, Star, Trash2, Wallet,
  type LucideIcon,
} from "lucide-react";
import type { WorkspaceFeatures } from "@/types";

export interface BuiltinModule {
  labelKey: string;
  icon: LucideIcon;
  /**
   * Downloads the page or dialog when it is first opened. It ships with the app, so Android and desktop read it
   * from the device. Modules without a loader are part of the note workspace, which is always loaded.
   */
  load?: () => Promise<{ default: ComponentType<never> }>;
  /** Workspace switch on the server that can turn the module off. */
  feature?: keyof WorkspaceFeatures;
  /** Works with the data on this device; the others need the server. */
  offline: boolean;
  /** Sidebar presets that show the module; "full" shows every module. */
  presets: readonly ("minimal" | "knowledge" | "office" | "personal")[];
}

const defineModules = <Id extends string>(modules: Record<Id, BuiltinModule>) => modules;

/** Every built-in module once, in default sidebar order. The sidebar, settings and presets all read this table. */
export const BUILTIN_MODULES = defineModules({
  issues: { labelKey: "sidebar.issues", icon: CircleDot, load: () => import("@/components/issues/WorkspaceIssues"), offline: false, presets: ["office"] },
  "ai-collaboration": { labelKey: "aiCollaboration.entry", icon: Sparkles, load: () => import("@/components/aiCollaboration/AICollaborationDialog"), offline: false, presets: [] },
  "ai-memory": { labelKey: "aiMemory.navLabel", icon: Archive, load: () => import("@/components/AIMemoryHub"), offline: false, presets: [] },
  all: { labelKey: "sidebar.allNotes", icon: Files, offline: true, presets: ["minimal", "knowledge", "office", "personal"] },
  notifications: { labelKey: "sidebar.notifications", icon: Bell, load: () => import("@/components/issues/NotificationCenter"), offline: false, presets: ["office"] },
  favorites: { labelKey: "sidebar.favorites", icon: Star, load: () => import("@/features/favorites/FavoritesPage"), feature: "favorites", offline: true, presets: ["minimal", "knowledge", "office", "personal"] },
  files: { labelKey: "sidebar.fileManager", icon: FolderOpen, load: () => import("@/components/FileManager"), feature: "files", offline: true, presets: ["knowledge", "office"] },
  diary: { labelKey: "sidebar.dailyRecords", icon: NotebookPen, load: () => import("@/components/DiaryCenter"), feature: "diaries", offline: true, presets: ["personal"] },
  tasks: { labelKey: "sidebar.tasks", icon: ListTodo, load: () => import("@/components/TaskCenter"), feature: "tasks", offline: true, presets: ["office", "personal"] },
  mindmaps: { labelKey: "sidebar.mindMaps", icon: BrainCircuit, load: () => import("@/components/MindMapEditor"), feature: "mindmaps", offline: true, presets: ["knowledge"] },
  "ai-chat": { labelKey: "sidebar.aiChat", icon: Sparkles, load: () => import("@/components/AIChatReliabilityShell"), offline: false, presets: ["knowledge"] },
  shares: { labelKey: "sidebar.shareManagement", icon: Link2, load: () => import("@/components/ShareManagementPage"), offline: false, presets: ["office"] },
  finance: { labelKey: "sidebar.finance", icon: Wallet, load: async () => { await ensureTranslationModule("finance"); return import("@/features/finance/FinancePage"); }, offline: false, presets: ["personal"] },
  apps: { labelKey: "pluginApps.title", icon: Blocks, load: () => import("@/components/PluginApps"), offline: false, presets: [] },
  trash: { labelKey: "sidebar.trash", icon: Trash2, load: () => import("@/features/trash/TrashPage"), offline: true, presets: ["minimal", "knowledge", "office", "personal"] },
});

export type BuiltinModuleId = keyof typeof BUILTIN_MODULES;
