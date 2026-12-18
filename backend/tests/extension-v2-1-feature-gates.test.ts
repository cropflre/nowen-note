import assert from "node:assert/strict";
import test from "node:test";
import { nowenVersionSatisfies } from "../src/plugins/manifest";
import { getExtensionPlatformFeatureFlags } from "../src/plugins/featureFlags";
import { EXTENSION_V21_TARGET_NOWEN_VERSION, NOWEN_VERSION } from "../src/plugins/types";

const KEYS = [
  "NOWEN_EXTENSIONS_V21",
  "NOWEN_PLUGIN_STUDIO",
  "NOWEN_UI_EXTENSIONS",
  "NOWEN_UI_LAYOUT_EDITOR",
  "NOWEN_SANDBOXED_PLUGIN_UI",
  "NOWEN_FILE_PROCESSING_EXTENSIONS",
  "NOWEN_EXPERIMENTAL_DOCUMENT_TYPES",
  "NOWEN_EDITOR_ACTIONS",
  "NOWEN_PLUGIN_OPEN_MODE",
] as const;

function withEnv(values: Partial<Record<typeof KEYS[number], string>>, run: () => void): void {
  const previous = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  try {
    for (const key of KEYS) delete process.env[key];
    for (const [key, value] of Object.entries(values)) process.env[key] = value;
    run();
  } finally {
    for (const key of KEYS) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("self-hosted plugin feature gates default to enabled and can be disabled explicitly", () => {
  withEnv({}, () => assert.deepEqual(getExtensionPlatformFeatureFlags(), {
    extensionsV21: true,
    pluginStudio: true,
    uiExtensions: true,
    uiLayoutEditor: true,
    sandboxedPluginUi: true,
    fileProcessingExtensions: true,
    experimentalDocumentTypes: true,
    editorActions: true,
    openMode: true,
  }));
  withEnv({ NOWEN_EXTENSIONS_V21: "0", NOWEN_EDITOR_ACTIONS: "false", NOWEN_PLUGIN_OPEN_MODE: "off" }, () => assert.deepEqual(getExtensionPlatformFeatureFlags(), {
    extensionsV21: false,
    pluginStudio: false,
    uiExtensions: false,
    uiLayoutEditor: false,
    sandboxedPluginUi: false,
    fileProcessingExtensions: false,
    experimentalDocumentTypes: false,
    editorActions: false,
    openMode: false,
  }));
});

test("dependent V2.1 gates cannot bypass their parent capability when parent is explicitly disabled", () => {
  withEnv({ NOWEN_EXTENSIONS_V21: "0", NOWEN_PLUGIN_STUDIO: "true", NOWEN_FILE_PROCESSING_EXTENSIONS: "true", NOWEN_EXPERIMENTAL_DOCUMENT_TYPES: "true" }, () => {
    assert.deepEqual(getExtensionPlatformFeatureFlags(), {
      extensionsV21: false,
      pluginStudio: false,
      uiExtensions: false,
      uiLayoutEditor: false,
      sandboxedPluginUi: false,
      fileProcessingExtensions: false,
      experimentalDocumentTypes: false,
      editorActions: true,
      openMode: true,
    });
  });
  withEnv({ NOWEN_EXTENSIONS_V21: "1", NOWEN_PLUGIN_STUDIO: "yes", NOWEN_UI_EXTENSIONS: "true", NOWEN_UI_LAYOUT_EDITOR: "on", NOWEN_SANDBOXED_PLUGIN_UI: "enabled", NOWEN_FILE_PROCESSING_EXTENSIONS: "on", NOWEN_EXPERIMENTAL_DOCUMENT_TYPES: "enabled", NOWEN_EDITOR_ACTIONS: "0" }, () => {
    assert.deepEqual(getExtensionPlatformFeatureFlags(), {
      extensionsV21: true,
      pluginStudio: true,
      uiExtensions: true,
      uiLayoutEditor: true,
      sandboxedPluginUi: true,
      fileProcessingExtensions: true,
      experimentalDocumentTypes: true,
      editorActions: false,
      openMode: true,
    });
  });
});

test("current host meets the V2.1 compatibility target", () => {
  assert.ok(nowenVersionSatisfies(`>=${EXTENSION_V21_TARGET_NOWEN_VERSION}`, NOWEN_VERSION));
  assert.equal(EXTENSION_V21_TARGET_NOWEN_VERSION, "1.6.0");
});
