import i18n from "../index";
import { appLanguages } from "../locale";
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";

type TranslationTree = Record<string, unknown>;

function getPath(tree: TranslationTree, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    return (value as TranslationTree)[key];
  }, tree);
}

function leafEntries(tree: unknown, prefix = ""): Array<[string, string]> {
  if (!tree || typeof tree !== "object" || Array.isArray(tree)) return [];
  const result: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(tree as TranslationTree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") result.push([path, value]);
    else result.push(...leafEntries(value, path));
  }
  return result.sort(([a], [b]) => a.localeCompare(b));
}

function interpolationNames(value: string): string[] {
  return Array.from(value.matchAll(/{{\s*([\w.-]+)\s*}}/g), (match) => match[1]).sort();
}

function sourceFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "__tests__" || entry.name === "i18n" ? [] : sourceFiles(path);
    }
    return [".ts", ".tsx"].includes(extname(entry.name)) && !entry.name.includes(".test.")
      ? [path]
      : [];
  });
}

function literalTranslationKeys(root: string): string[] {
  const keys = new Set<string>();
  const callPattern = /\b(?:t|tr|i18n\.t)\(\s*["'`]([^"'`$]+)["'`](?!\s*\+)/g;
  for (const path of sourceFiles(root)) {
    const source = readFileSync(path, "utf8");
    if (!source.includes("react-i18next") && !/\bi18n\.t\(/.test(source)) continue;
    for (const match of source.matchAll(callPattern)) keys.add(match[1]);
  }
  return [...keys].sort();
}

const zh = i18n.getResourceBundle("zh-CN", "translation") as TranslationTree;
const en = i18n.getResourceBundle("en", "translation") as TranslationTree;

const criticalNamespaces = [
  "editorError",
  "workspaceMembers",
  "attachmentDetail",
  "settings.versionCompare",
  "dataManager.sync",
  "dataManager.desktopData",
] as const;

function expectNamespaceParity(namespace: string) {
  const zhEntries = leafEntries(getPath(zh, namespace));
  const enEntries = leafEntries(getPath(en, namespace));

  expect(zhEntries.length).toBeGreaterThan(0);
  expect(zhEntries.map(([path]) => path)).toEqual(enEntries.map(([path]) => path));

  const enByPath = new Map(enEntries);
  for (const [path, zhValue] of zhEntries) {
    const enValue = enByPath.get(path);
    expect(enValue, `${namespace}.${path} must exist in English`).toBeTypeOf("string");
    expect(interpolationNames(zhValue)).toEqual(interpolationNames(enValue!));
  }
}

describe("release i18n coverage", () => {
  it.each(["zh-CN", "en"])("defines dynamic slash block labels and descriptions in %s", (language) => {
    for (const type of ["columns", "callout", "details"]) {
      const label = `slash.${type}`;
      const description = `${label}Desc`;
      expect(i18n.getResource(language, "translation", label), label)
        .toBe(i18n.getResource(language, "translation", `slash.convert.${type}`));
      expect(i18n.getResource(language, "translation", description), description).toBeTypeOf("string");
      expect(i18n.t(description, { lng: language })).not.toBe(description);
    }
  });

  it("keeps plugin app and inspector translations in parity", () => {
    expectNamespaceParity("pluginApps");
    expectNamespaceParity("extensionCenter");
    expectNamespaceParity("editorActions");
  });

  it("keeps AI assistant connection and team-space authorization copy in parity", () => {
    expectNamespaceParity("mcpConnect");
    const source = readFileSync(join(process.cwd(), "src/components/settings/McpQuickConnect.tsx"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(source.match(/[㐀-鿿]/u), "McpQuickConnect must not hardcode Chinese UI copy").toBeNull();
  });

  it("keeps Preferences translations in parity", () => {
    expectNamespaceParity("preferences");
    expect(getPath(zh, "settings.preferences")).toBe("使用偏好");
    expect(getPath(en, "settings.preferences")).toBe("Preferences");
  });
  it("rejects invalid values in the complete runtime resources", () => {
    function invalidLeaves(value: unknown, path = ""): string[] {
      if (typeof value === "string") return [];
      if (!value || typeof value !== "object" || Array.isArray(value)) return [path];
      return Object.entries(value).flatMap(([key, child]) => invalidLeaves(child, path ? `${path}.${key}` : key));
    }
    for (const language of Object.keys(appLanguages)) {
      const messages = i18n.getResourceBundle(language, "translation");
      expect(invalidLeaves(messages), language).toEqual([]);
    }
  });

  it("语言目录、选择器和实际加载的语言包一致", () => {
    const files = readdirSync(join(process.cwd(), "src/i18n/locales"))
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -5));
    expect(files.sort()).toEqual(Object.keys(appLanguages).sort());
    for (const language of files) {
      const source = readFileSync(join(process.cwd(), "src/i18n/locales", language + ".json"), "utf8");
      expect(i18n.getResourceBundle(language, "translation")).toEqual(JSON.parse(source));
    }
  });

  it.each(Object.keys(appLanguages).filter((language) => language !== "en"))(
    "%s 语言包覆盖所有键，并保留插值变量和换行",
    (language) => {
      const tree = i18n.getResourceBundle(language, "translation");
      const reference = new Map(leafEntries(en));
      const entries = leafEntries(tree);
      const errors: string[] = [];
      for (const [path, value] of entries) {
        const original = reference.get(path);
        if (original === undefined || (!value.trim() && original.trim())
          || value.split("\n").length !== original.split("\n").length
          || interpolationNames(value).join(",") !== interpolationNames(original).join(",")) {
          errors.push(path);
        }
      }
      expect(errors).toEqual([]);
      const missing = [...reference.keys()].filter((key) => getPath(tree, key) === undefined);
      expect(missing.length, missing.slice(0, 10).join(", ")).toBe(0);
    },
  );

  it.each(Object.keys(appLanguages))("%s 保留迁移权限名、工具名和文件路径", (language) => {
    const tree = i18n.getResourceBundle(language, "translation");
    const scopes = getPath(tree, "migration.connectionScopes");
    for (const scope of ["export:import", "notes:read/write", "notebooks:read/write", "tags:write", "attachments:write"]) {
      expect(scopes).toContain(scope);
    }
    const prompt = getPath(tree, "migration.prompt");
    for (const token of ["nowen_migration_capabilities", "NMF v1", "manifest.json", "notes/", "assets/", "jobId"]) {
      expect(prompt).toContain(token);
    }
  });

  it("has no empty strings in the complete runtime resources", () => {
    // These optional task actions deliberately suppress buttons; idle migration has no status message.
    const intentionallyEmpty = new Set([
      "migration.setup.status.idle",
      "tasks.empty.no-dependencies.action",
      "tasks.empty.no-projects.action",
      "tasks.empty.no-reminders.action",
      "tasks.empty.no-scheduled.action",
      "tasks.empty.no-templates.action",
    ]);
    for (const [language, tree] of [["zh-CN", zh], ["en", en]] as const) {
      expect(leafEntries(tree).filter(([path, value]) => !value.trim() && !intentionallyEmpty.has(path) && !(language === "en" && path === "noteList.calendarMonth")).map(([path]) => `${language}:${path}`)).toEqual([]);
      // English calendar displays the month as a number after a slash and needs no suffix.
      if (language === "en") expect(getPath(tree, "noteList.calendarMonth")).toBe("");
      for (const path of intentionallyEmpty) expect(getPath(tree, path), `${language}:${path}`).toBe("");
    }
  });

  it("keeps the complete runtime translation trees in parity", () => {
    const zhEntries = leafEntries(zh);
    const enEntries = leafEntries(en);
    const zhPaths = zhEntries.map(([path]) => path);
    const enPaths = enEntries.map(([path]) => path);

    expect(zhPaths.filter((path) => !enPaths.includes(path))).toEqual([]);
    expect(enPaths.filter((path) => !zhPaths.includes(path))).toEqual([]);

    const enByPath = new Map(enEntries);
    for (const [path, zhValue] of zhEntries) {
      expect(interpolationNames(zhValue), `${path} interpolation variables`).toEqual(
        interpolationNames(enByPath.get(path)!),
      );
    }

    expect(
      enEntries
        .filter(([path, value]) => path !== "language.zh" && /[\u3400-\u9fff]/u.test(value))
        .map(([path]) => path),
    ).toEqual([]);
  });

  it("prevents untranslated Chinese UI literals in protected critical flows", () => {
    const criticalFiles = [
      "components/settings/MobileAccountSettings.tsx",
      "components/settings/MobileSyncSettings.tsx",
      "components/settings/ServerConnectionSettings.tsx",
      "components/SyncStatusBadge.tsx",
      "components/EncryptedNoteCreateDialog.tsx",
      "components/EncryptedBlockDialog.tsx",
      "components/EncryptedNotePane.tsx",
      "components/BackupWebDavBridge.tsx",
      "components/CreateNoteMenu.tsx",
      "components/KnowledgeTreeCreateDropdown.tsx",
      "components/KnowledgeTreeSortButton.tsx",
      "components/KnowledgeTreeBatchActions.tsx",
      "components/KnowledgeTreePanel.tsx",
      "components/MobileKnowledgeTreePanel.tsx",
      "components/ShareModal.tsx",
      "components/CodeBlockView.tsx",
      "components/AIChatPanel.tsx",
      "components/settings/preferences/PreferencesPanel.tsx",
      "components/settings/preferences/PreferenceControls.tsx",
      "components/settings/preferences/NavigationModuleSettings.tsx",
      "components/settings/preferences/useDeviceLayoutPreferences.ts",
      "components/settings/preferences/preferenceSearch.ts",
      "components/settings/preferences/revealSettingsTarget.ts",
      "components/settings/preferences/navigationModules.ts",
      "components/settings/preferences/preferenceFeedback.ts",
      "components/settings/AdminWebUiSetting.tsx",
      "components/settings/AIMemoryArchiveSetting.tsx",
    ] as const;
    for (const path of criticalFiles) {
      const source = readFileSync(join(process.cwd(), "src", path), "utf8");
      const withoutComments = source
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      expect(withoutComments.match(/[\u3400-\u9fff]/u), path).toBeNull();
    }
  });

  it("keeps desktop data migration copy out of hardcoded JSX and messages", () => {
    const source = readFileSync(join(process.cwd(), "src/components/DataManager.tsx"), "utf8");
    const migrationSection = source.split("function DesktopDataSafetyCard")[1]?.split("export default function DataManager()")[0];
    expect(migrationSection).toBeTruthy();
    expect(migrationSection!.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")).not.toMatch(/[\u3400-\u9fff]/u);
  });

  it("uses the active language in the note icon picker", () => {
    const source = readFileSync(join(process.cwd(), "src/components/NoteIconPickerModal.tsx"), "utf8");
    expect(source).toContain("useTranslation()");
    expect(source).toContain('title: t("editorExtra.iconTitle")');
    expect(source).not.toContain('localStorage.getItem("i18nextLng")');
  });

  it("covers mobile account, sync status and verified server connection in both languages", () => {
    for (const namespace of ["mobileAccount", "mobileSync", "serverConnection", "syncBadge", "encryptedUi", "encryptedCreate", "encryptedBlock", "encryptedNote", "webdav", "codeToolbar", "aiChatUi", "shareUi", "editorOps", "editorToolbar", "desktopSafety", "knowledgeTreeUi"]) {
      const chinese = leafEntries(getPath(zh, namespace));
      const english = leafEntries(getPath(en, namespace));
      expect(chinese.map(([key]) => key)).toEqual(english.map(([key]) => key));
      expect(chinese.length).toBeGreaterThan(0);
      for (const [key, value] of chinese) {
        const englishValue = english.find(([name]) => name === key)?.[1];
        expect(englishValue, `${namespace}.${key}`).toBeTypeOf("string");
        expect(interpolationNames(value)).toEqual(interpolationNames(englishValue!));
      }
    }
  });

  it("defines every literal translation key as a string in all five languages", () => {
    const keys = literalTranslationKeys(join(process.cwd(), "src"));
    for (const language of Object.keys(appLanguages)) {
      const bundle = i18n.getResourceBundle(language, "translation");
      expect(keys.filter((key) => typeof getPath(bundle, key) !== "string"), language).toEqual([]);
    }
  });

  it("keeps all five shipped resource dictionaries in key and interpolation parity", () => {
    const reference = new Map(leafEntries(en));
    for (const language of Object.keys(appLanguages)) {
      const current = new Map(leafEntries(i18n.getResourceBundle(language, "translation")));
      expect([...current.keys()], language).toEqual([...reference.keys()]);
      const mismatches = [...reference].filter(([key, value]) => {
        const translated = current.get(key)!;
        return interpolationNames(value).join("|") !== interpolationNames(translated).join("|");
      }).map(([key]) => key);
      expect(mismatches, language).toEqual([]);
    }
  });

  it.each(criticalNamespaces)("keeps %s key and interpolation parity", (namespace) => {
    expectNamespaceParity(namespace);
  });

  it("keeps Youdao import translation parity", () => {
    expectNamespaceParity("youdaoImport");
  });

  it("keeps download translation parity", () => {
    expectNamespaceParity("download");
  });

  it("keeps Mi Cloud progress translation parity", () => {
    expectNamespaceParity("miCloud");
  });

  it("keeps large-document translation parity", () => {
    expectNamespaceParity("markdown.largeDocument");
  });

  it("keeps workspace layout translation parity", () => {
    expectNamespaceParity("workspaceLayout");
  });

  it("keeps security settings addon translation parity", () => {
    expectNamespaceParity("securitySettings");
  });

  it("keeps diary Markdown translation parity", () => {
    expectNamespaceParity("diary");
  });

  it("keeps editor split translation parity", () => {
    expectNamespaceParity("editorTabs");
  });

  it("patches the known sidebar locale drift in both directions", () => {
    for (const key of [
      "emptyTrash",
      "emptyTrashConfirmTitle",
      "emptyTrashConfirm",
      "emptyTrashSuccess",
      "emptyTrashSkipped",
      "emptyTrashEmpty",
      "emptyTrashFailed",
      "taskCount",
      "taskCount_plural",
    ]) {
      expect(getPath(zh, `sidebar.${key}`), `zh-CN sidebar.${key}`).toBeTypeOf("string");
      expect(getPath(en, `sidebar.${key}`), `en sidebar.${key}`).toBeTypeOf("string");
    }
  });

  it("defines realtime note deletion notices in both languages", () => {
    expect(getPath(zh, "noteList.noteMovedToTrash")).toBe("该笔记已被移入回收站");
    expect(getPath(en, "noteList.noteMovedToTrash")).toBe("This note was moved to Trash");
    expect(getPath(zh, "noteList.noteDeleted")).toBe("该笔记已被删除");
    expect(getPath(en, "noteList.noteDeleted")).toBe("This note was deleted");
  });
});
