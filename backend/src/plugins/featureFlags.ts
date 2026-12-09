import type { ExtensionPlatformFeatureFlags } from "./types.js";

const TRUE_VALUES = new Set(["1", "true", "yes", "on", "enabled"]);
const FALSE_VALUES = new Set(["0", "false", "no", "off", "disabled"]);

function envFlag(name: string, defaultValue = true): boolean {
  const raw = String(process.env[name] || "").trim().toLowerCase();
  if (!raw) return defaultValue;
  if (FALSE_VALUES.has(raw)) return false;
  return TRUE_VALUES.has(raw);
}

/**
 * Self-hosted deployments enable plugin platform capabilities by default so users can freely DIY
 * and install official/community extensions; explicit env flags ("0"/"false"/"off") still disable them.
 */
export function getExtensionPlatformFeatureFlags(): Readonly<ExtensionPlatformFeatureFlags> {
  const extensionsV21 = envFlag("NOWEN_EXTENSIONS_V21", true);
  const uiExtensions = extensionsV21 && envFlag("NOWEN_UI_EXTENSIONS", true);
  const uiLayoutEditor = uiExtensions && envFlag("NOWEN_UI_LAYOUT_EDITOR", true);
  const fileProcessingExtensions = extensionsV21 && envFlag("NOWEN_FILE_PROCESSING_EXTENSIONS", true);
  return Object.freeze({
    extensionsV21,
    pluginStudio: extensionsV21 && envFlag("NOWEN_PLUGIN_STUDIO", true),
    uiExtensions,
    uiLayoutEditor,
    sandboxedPluginUi: uiLayoutEditor && envFlag("NOWEN_SANDBOXED_PLUGIN_UI", true),
    fileProcessingExtensions,
    experimentalDocumentTypes: fileProcessingExtensions && envFlag("NOWEN_EXPERIMENTAL_DOCUMENT_TYPES", true),
    editorActions: envFlag("NOWEN_EDITOR_ACTIONS", true),
    openMode: envFlag("NOWEN_PLUGIN_OPEN_MODE", true),
  });
}

/**
 * Open mode: installs skip quarantine and permission approval, V2/V3 quotas are relaxed and API V4
 * plugins may run in-process. Evaluated on every call, so turning it off restores the strict rules.
 */
export function isPluginOpenMode(): boolean {
  return getExtensionPlatformFeatureFlags().openMode;
}

export function isExtensionV21Enabled(): boolean {
  return getExtensionPlatformFeatureFlags().extensionsV21;
}

export function assertExtensionV21Enabled(capability = "Plugin API V2.1"): void {
  if (!isExtensionV21Enabled()) {
    throw Object.assign(new Error(`${capability} 当前未启用`), { code: "PLUGIN_V21_FEATURE_DISABLED" });
  }
}
