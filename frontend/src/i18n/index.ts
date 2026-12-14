import { enMigrationTranslations, zhCNMigrationTranslations } from "./migrationTranslations";
import { enAIMemoryTranslations, zhCNAIMemoryTranslations } from "./aiMemoryTranslations";
import { enAssetAITranslations, zhCNAssetAITranslations } from "./assetAITranslations";
import { enAICollaborationTranslations, zhCNAICollaborationTranslations } from "./aiCollaborationTranslations";
import { enAssetReliabilityTranslations, zhCNAssetReliabilityTranslations } from "./assetReliabilityTranslations";
import { enAssetToolsTranslations, zhCNAssetToolsTranslations } from "./assetToolsTranslations";
import { enAssetOrganizationTranslations, zhCNAssetOrganizationTranslations } from "./assetOrganizationTranslations";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import {
  normalizeAppLanguage,
  readDesktopSystemLocale,
  syncDocumentLanguage,
} from "./locale";
import zhCN from "./locales/zh-CN.json";
import en from "./locales/en.json";
import {
  enAdditionalTranslations,
  zhCNAdditionalTranslations,
} from "./additionalTranslations";
import {
  enYoudaoTranslations,
  zhCNYoudaoTranslations,
} from "./youdaoTranslations";
import {
  enDownloadNetworkTranslations,
  zhCNDownloadNetworkTranslations,
} from "./downloadNetworkTranslations";
import {
  enMiCloudProgressTranslations,
  zhCNMiCloudProgressTranslations,
} from "./miCloudProgressTranslations";
import {
  enLargeDocumentTranslations,
  zhCNLargeDocumentTranslations,
} from "./largeDocumentTranslations";
import {
  enWorkspaceLayoutTranslations,
  zhCNWorkspaceLayoutTranslations,
} from "./workspaceLayoutTranslations";
import {
  enSecurityAddonTranslations,
  zhCNSecurityAddonTranslations,
} from "./securityAddonTranslations";
import {
  enDiaryMarkdownTranslations,
  zhCNDiaryMarkdownTranslations,
} from "./diaryMarkdownTranslations";
import {
  enEditorSplitTranslations,
  zhCNEditorSplitTranslations,
} from "./editorSplitTranslations";
import {
  enCoverageTranslations,
  zhCNCoverageTranslations,
} from "./coverageTranslations";
import { enWorkspaceIssuesTranslations, zhCNWorkspaceIssuesTranslations } from "./workspaceIssuesTranslations";
import { installLegacySettingsI18nBridge } from "./legacySettingsI18nBridge";
import { enVoiceTranslations, zhCNVoiceTranslations } from "./voiceTranslations";
import { enEncryptedConversionTranslations, zhCNEncryptedConversionTranslations } from "./encryptedConversionTranslations";
import { enTaskComposerTranslations, zhCNTaskComposerTranslations } from "./taskComposerTranslations";
import { enFileExplorerTranslations, zhCNFileExplorerTranslations } from "./fileExplorerTranslations";
import { enTaskRemovalTranslations, zhCNTaskRemovalTranslations } from "./taskRemovalTranslations";
import { enPluginAppTranslations, zhCNPluginAppTranslations } from "./pluginAppTranslations";
import { enExtensionCenterTranslations, zhCNExtensionCenterTranslations } from "./extensionCenterTranslations";
import { enEditorActionTranslations, zhCNEditorActionTranslations } from "./editorActionTranslations";
import { enAutomationTranslations, zhCNAutomationTranslations } from "./automationTranslations";
import { enMcpConnectTranslations, zhCNMcpConnectTranslations } from "./mcpConnectTranslations";
import { enPreferencesTranslations, zhCNPreferencesTranslations } from "./preferencesTranslations";
import { enMobileLiteTranslations, zhCNMobileLiteTranslations } from "./mobileLiteTranslations";
import { enEcosystemTranslations, zhCNEcosystemTranslations } from "./ecosystemTranslations";
import { enFinanceTranslations, zhCNFinanceTranslations } from "./financeTranslations";
import { enLogsTranslations, zhCNLogsTranslations } from "./logsTranslations";
import { enHtmlAttachmentNoteTranslations, zhCNHtmlAttachmentNoteTranslations } from "./htmlAttachmentNoteTranslations";
import { enHtmlNoteFormatTranslations, zhCNHtmlNoteFormatTranslations } from "./htmlNoteFormatTranslations";
import { enNovelStudioTranslations, zhCNNovelStudioTranslations } from "./novelStudioTranslations";
import { enDiagramTranslations, zhCNDiagramTranslations } from "./diagramTranslations";

function mergeTranslations(base: any, patch: any): any {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const result = { ...(base && typeof base === "object" ? base : {}) };
  for (const [key, value] of Object.entries(patch)) {
    result[key] =
      value && typeof value === "object" && !Array.isArray(value)
        ? mergeTranslations(result[key], value)
        : value;
  }
  return result;
}

function mergeTranslationPatches(base: any, ...patches: any[]): any {
  return patches.reduce((current, patch) => mergeTranslations(current, patch), base);
}

const zhCNWithReleaseTranslations = mergeTranslationPatches(
  zhCN,
  zhCNAdditionalTranslations,
  zhCNYoudaoTranslations,
  zhCNDownloadNetworkTranslations,
  zhCNMiCloudProgressTranslations,
  zhCNLargeDocumentTranslations,
  zhCNWorkspaceLayoutTranslations,
  zhCNSecurityAddonTranslations,
  zhCNDiaryMarkdownTranslations,
  zhCNEditorSplitTranslations,
  zhCNCoverageTranslations,
  zhCNWorkspaceIssuesTranslations,
  zhCNVoiceTranslations,
  zhCNEncryptedConversionTranslations,
  zhCNTaskComposerTranslations,
  zhCNFileExplorerTranslations,
  zhCNAssetOrganizationTranslations,
  zhCNAssetReliabilityTranslations,
  zhCNAssetToolsTranslations,
  zhCNAssetAITranslations,
  zhCNAICollaborationTranslations,
  zhCNTaskRemovalTranslations,
  zhCNPluginAppTranslations,
  zhCNExtensionCenterTranslations,
  zhCNEditorActionTranslations,
  zhCNAutomationTranslations,
  zhCNMigrationTranslations,
  zhCNAIMemoryTranslations,
  zhCNMcpConnectTranslations,
  zhCNPreferencesTranslations,
  zhCNMobileLiteTranslations,
  zhCNEcosystemTranslations,
  zhCNFinanceTranslations,
  zhCNLogsTranslations,
  zhCNHtmlAttachmentNoteTranslations,
  zhCNHtmlNoteFormatTranslations,
  zhCNNovelStudioTranslations,
  zhCNDiagramTranslations,
);

const enWithReleaseTranslations = mergeTranslationPatches(
  en,
  enAdditionalTranslations,
  enYoudaoTranslations,
  enDownloadNetworkTranslations,
  enMiCloudProgressTranslations,
  enLargeDocumentTranslations,
  enWorkspaceLayoutTranslations,
  enSecurityAddonTranslations,
  enDiaryMarkdownTranslations,
  enEditorSplitTranslations,
  enCoverageTranslations,
  enWorkspaceIssuesTranslations,
  enVoiceTranslations,
  enEncryptedConversionTranslations,
  enTaskComposerTranslations,
  enFileExplorerTranslations,
  enAssetOrganizationTranslations,
  enAssetReliabilityTranslations,
  enAssetToolsTranslations,
  enAssetAITranslations,
  enAICollaborationTranslations,
  enTaskRemovalTranslations,
  enPluginAppTranslations,
  enExtensionCenterTranslations,
  enEditorActionTranslations,
  enAutomationTranslations,
  enMigrationTranslations,
  enAIMemoryTranslations,
  enMcpConnectTranslations,
  enPreferencesTranslations,
  enMobileLiteTranslations,
  enEcosystemTranslations,
  enFinanceTranslations,
  enLogsTranslations,
  enHtmlAttachmentNoteTranslations,
  enHtmlNoteFormatTranslations,
  enNovelStudioTranslations,
  enDiagramTranslations,
);

const zhCNWithRuntimeOverrides = mergeTranslations(
  zhCNWithReleaseTranslations,
  {
    auth: {
      ugreenAccess: {
        // Android/iOS 只能在系统浏览器中打开绿联远程工作台，不能回到当前 App 自动续登。
        button: "在系统浏览器中打开",
      },
    },
    tiptap: {
      indent: "增加块级缩进（代码块内 Tab 仅调整代码内容）",
      outdent: "减少块级缩进（代码块内 Shift+Tab 仅调整代码内容）",
    },
  },
);

const enWithRuntimeOverrides = mergeTranslations(
  enWithReleaseTranslations,
  {
    auth: {
      ugreenAccess: {
        // Native mobile opens the UGREEN workspace in the system browser; it does not resume in-app sign-in.
        button: "Open in system browser",
      },
    },
    tiptap: {
      indent: "Increase block indent (Tab only indents code inside code blocks)",
      outdent: "Decrease block indent (Shift+Tab only indents code inside code blocks)",
    },
  },
);

const languageDetector = new LanguageDetector();
languageDetector.addDetector({
  name: "desktopSystemLocale",
  lookup() {
    return readDesktopSystemLocale() ?? undefined;
  },
});

function notifyDesktopLanguage(language: "zh-CN" | "en") {
  try {
    if (typeof window === "undefined") return;
    const desktop = (window as unknown as {
      nowenDesktop?: { setLanguage?: (lang: "zh-CN" | "en") => void };
    }).nowenDesktop;
    desktop?.setLanguage?.(language);
  } catch {
    // Ignore when desktop bridge is unavailable.
  }
}

i18n
  .use(languageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      "zh-CN": { translation: zhCNWithRuntimeOverrides },
      en: { translation: enWithRuntimeOverrides },
    },
    supportedLngs: ["zh-CN", "en"],
    fallbackLng: "en",
    interpolation: {
      escapeValue: false,
    },
    detection: {
      order: ["localStorage", "desktopSystemLocale", "navigator"],
      lookupLocalStorage: "i18nextLng",
      caches: [],
      convertDetectedLanguage: (lng) => normalizeAppLanguage(lng),
    },
  });

const initialLanguage = syncDocumentLanguage(i18n.resolvedLanguage || i18n.language);
notifyDesktopLanguage(initialLanguage);

i18n.on("languageChanged", (lng) => {
  const normalized = syncDocumentLanguage(lng);
  notifyDesktopLanguage(normalized);
});

// Release compatibility: translate only known legacy hardcoded copy inside SettingsModal.
// The bridge is DOM-scoped and does not touch the note/editor workspace.
installLegacySettingsI18nBridge(i18n);

export default i18n;
