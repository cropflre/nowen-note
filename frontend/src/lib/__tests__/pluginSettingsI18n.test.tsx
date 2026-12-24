import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";

const { api } = vi.hoisted(() => ({
  api: {
    list: vi.fn().mockResolvedValue([]),
    imageUploadHandlers: vi.fn().mockResolvedValue({ handlers: [], active: null }),
    bundled: vi.fn().mockResolvedValue([{ id: "nowenlab.novel-studio", name: "网文工坊", description: "中文服务端描述", version: "1.0.0", installed: false }]),
    getDeveloperMode: vi.fn().mockResolvedValue({ enabled: true, available: true }),
    registrySources: vi.fn().mockResolvedValue([]),
    features: vi.fn().mockResolvedValue({ openMode: false }),
    getRuntimePolicy: vi.fn().mockResolvedValue({ allowNodeRuntime: false }),
    installBundled: vi.fn(),
    setRuntimePolicy: vi.fn(),
  },
}));
vi.mock("@/lib/pluginApi", () => ({ NOVEL_STUDIO_PLUGIN_ID: "nowenlab.novel-studio", pluginApi: api }));
vi.mock("../../components/settings/plugins/WechatCaptureSettings", () => ({ WechatCaptureSettings: () => null }));
vi.mock("../../components/settings/plugins/PluginInboundSettings", () => ({ PluginInboundSettings: () => null }));
import PluginSettingsTab from "../../components/settings/plugins/PluginSettingsTab";

let root: Root, container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); await i18n.changeLanguage("zh-CN"); });
  container.remove();
  vi.unstubAllGlobals();
});
describe("extension settings localization", () => {
  it.each(["zh-CN", "zh-TW", "en", "ja", "ko"])("renders localized admin tabs and bundled metadata (%s)", async (lang) => {
    await act(async () => { await i18n.changeLanguage(lang); root.render(<PluginSettingsTab isAdmin />); });
    const t = i18n.getFixedT(lang);
    for (const key of ["debug", "updates", "sources", "bundledTitle", "bundledDescription", "installEnable", "novelDescription", "imageHandlerTitle", "imageHandlerDefault"]) {
      expect(i18n.exists(`extensionSettings.${key}`, { lng: lang, fallbackLng: false })).toBe(true);
      expect(container.textContent).toContain(t(`extensionSettings.${key}`));
    }
    expect(container.textContent).toContain(t("novelStudio.title"));
    expect(container.textContent).not.toContain("中文服务端描述");
    const updates = [...container.querySelectorAll("button")].find((button) => button.textContent === t("extensionSettings.updates"))!;
    await act(async () => updates.click());
    expect(container.textContent).toContain(t("extensionSettings.updatesDescription"));
    const developer = [...container.querySelectorAll("button")].find((button) => button.textContent === t("extensionSettings.sources"))!;
    await act(async () => developer.click());
    expect(container.textContent).toContain(t("extensionSettings.registryDescription"));
    expect(container.textContent).toContain(t("extensionSettings.developerDescription"));
    expect(api.installBundled).not.toHaveBeenCalled();
    expect(api.setRuntimePolicy).not.toHaveBeenCalled();
  });
});
