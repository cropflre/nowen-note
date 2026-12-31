import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import AISettingsReliabilityShell from "../AISettingsReliabilityShell";

const mocks = vi.hoisted(() => ({
  proxyStatus: vi.fn(),
  available: vi.fn(),
  discoverModels: vi.fn(),
  getStatus: vi.fn(),
  setEnabled: vi.fn(),
  cliBridgeStatus: vi.fn(),
  workBuddyAccount: vi.fn(),
  doubaoAccount: vi.fn(),
  workBuddyModels: vi.fn(),
  detectCli: vi.fn(),
  cliAuth: vi.fn(),
  cliModels: vi.fn(),
}));

vi.mock("@/lib/aiProfiles", () => ({
  aiProfiles: mocks,
  emitAIProfilesChanged: vi.fn(),
  getAIProfilesScope: () => "session-a",
}));
vi.mock("@/lib/aiConnection", () => ({
  useAIConnectionAvailable: () => true,
  rememberAIProfileConnection: vi.fn(),
}));
vi.mock("@/lib/aiReliable", () => ({
  getReliableAIStatus: mocks.getStatus,
  setReliableAIEnabled: mocks.setEnabled,
}));
vi.mock("@/components/settings/PluginPromptPackSettingsSection", () => ({ default: () => null }));
vi.mock("@/components/SpeechSettingsPanel", () => ({ default: () => null }));
vi.mock("@/components/EmbeddingSettingsPanel", () => ({ default: () => null }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("AI assistant settings localization", () => {
  let host: HTMLDivElement;
  let root: Root;
  const status = {
    enabled: true, provider: "openai", model: "chat-test", embeddingModel: null,
    index: { pending: 0, processing: 0, totalNotes: 4, indexedNotes: 3, configured: true, vectorState: "ready", vectorDimension: 1024 },
  };
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage("en");
    mocks.getStatus.mockResolvedValue(status);
    mocks.workBuddyAccount.mockResolvedValue({available:true,state:"signedIn",enabled:true,model:"fixture-model"});
    mocks.doubaoAccount.mockResolvedValue({available:true,state:"signedOut",enabled:false});
    mocks.workBuddyModels.mockResolvedValue({models:[{id:"fixture-model",name:"Fixture Model"}],model:"fixture-model"});
    mocks.detectCli.mockResolvedValue({tools:["codex"],config:{enabled:true,tool:"codex",model:""}});
    mocks.cliAuth.mockResolvedValue({state:"signedIn"});
    mocks.cliModels.mockResolvedValue({models:[]});
    mocks.setEnabled.mockResolvedValue({ ...status, enabled: false });
    mocks.available.mockResolvedValue({
      personalProfiles: [{ id: "profile", name: "Saved profile 1", provider: "custom", apiUrl: "https://example.test/v1", apiKey: "****", apiKeySet: true, model: "chat-test" }],
      sharedProfiles: [], sharedSupported: false, isAdmin: false, active: { scope: "personal", id: "profile" },
    });
    mocks.proxyStatus.mockResolvedValue({ enabled: false, valid: true, message: "AI 服务请求直连（未配置服务器代理）" });
    mocks.discoverModels.mockResolvedValue({ models: [{ id: "chat-test" }] });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

  it("explains the disabled CLI on a direct-server desktop without probing the server for tools", async () => {
    vi.stubGlobal("nowenDesktop", { isDesktop: true });
    try {
      await act(async () => { await i18n.changeLanguage("zh-CN"); });
      await act(async () => root.render(<AISettingsReliabilityShell serverSettings={<span>AI 对话归档</span>} />));
      const toggle = host.querySelector<HTMLButtonElement>('[aria-label="优先使用本机 CLI"]');
      expect(toggle?.disabled).toBe(true);
      expect(host.textContent).toContain("切回本地离线模式");
      expect(host.textContent!.indexOf("优先使用本机 CLI")).toBeLessThan(host.textContent!.indexOf("AI 对话归档"));
      expect(host.querySelector('input[name="local-cli-tool"]')).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });

  it("shows one provider at a time, preserves login state, and folds explanations", async () => {
    mocks.getStatus.mockResolvedValue({...status,serverWorkBuddy:true});
    await act(async () => root.render(<AISettingsReliabilityShell />));
    const group=host.querySelector('[role="group"][aria-label="Account connections"]')!;
    const tabs=[...group.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const panels=[...group.querySelectorAll<HTMLElement>('[role="tabpanel"]')];
    expect(tabs).toHaveLength(2);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(panels[0].hidden).toBe(false);
    expect(panels[1].hidden).toBe(true);
    expect(panels[0].querySelector("#workbuddy-account-model")).not.toBeNull();
    const details=[...group.querySelectorAll("details")];
    expect(details).toHaveLength(2);
    expect(details.every(d=>!d.open)).toBe(true);
    await act(async()=>tabs[1].click());
    expect(panels[0].hidden).toBe(true);
    expect(panels[1].hidden).toBe(false);
    expect(panels[1].textContent).toContain(i18n.t("aiSettingsI18n.doubaoAccount.login"));
    expect(panels[0].querySelector<HTMLSelectElement>("#workbuddy-account-model")?.value).toBe("fixture-model");
    await act(async()=>tabs[1].dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true})));
    expect(panels[0].hidden).toBe(false);
  });

  it("keeps WorkBuddy account/model selection but never mounts web pairing on web or desktop", async () => {
    await act(async () => root.render(<AISettingsReliabilityShell />));
    expect(host.querySelector<HTMLSelectElement>("#workbuddy-account-model")?.value).toBe("fixture-model");
    expect(host.textContent).not.toContain("Web CLI bridge");
    expect(mocks.cliBridgeStatus).not.toHaveBeenCalled();
    vi.stubGlobal("nowenDesktop", { isDesktop: true });
    try {
      mocks.getStatus.mockResolvedValue({ ...status,localCli:{enabled:true,tool:"codex",model:""} });
      await act(async () => window.dispatchEvent(new Event("nowen:ai-settings-changed")));
      expect(host.querySelector('[aria-label="Prefer local CLI"]')).not.toBeNull();
      expect(host.querySelector<HTMLSelectElement>("#workbuddy-account-model")?.value).toBe("fixture-model");
      expect(host.textContent).not.toContain("Web CLI bridge");
      expect(mocks.cliBridgeStatus).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it("localizes the actual AI tab and legacy proxy response, and responds to all five languages without refetching the draft", async () => {
    await act(async () => root.render(<AISettingsReliabilityShell />));
    expect(host.textContent).not.toContain("Prefer local CLI");
    const profileLoadCount = mocks.available.mock.calls.length;
    for (const locale of ["en", "zh-CN", "zh-TW", "ja", "ko"]) {
      await act(async () => { await i18n.changeLanguage(locale); });
      for (const key of ["title", "description", "enabled", "proxyTitle", "proxyDirect", "proxyDirectMessage", "proxyScope", "profiles.title", "profiles.save", "customName", "customDesc"]) {
        expect(i18n.exists(`aiSettingsI18n.${key}`, { lng: locale })).toBe(true);
        expect(host.textContent).toContain(i18n.t(`aiSettingsI18n.${key}`));
      }
      expect(host.querySelector(`[aria-label="${i18n.t("aiSettingsI18n.proxyAria")}"]`)).not.toBeNull();
      expect(host.querySelector(`button[aria-label="${i18n.t("aiSettingsI18n.disableAction")}"]`)).not.toBeNull();
      expect(host.textContent).toContain(i18n.t("aiSettingsI18n.indexedNotes", { indexed: 3, total: 4 }));
      expect(host.textContent).toContain("Saved profile 1");
      if (locale === "en") expect(host.textContent).not.toContain("AI 服务请求直连");
    }
    expect(mocks.available.mock.calls.length).toBe(profileLoadCount);
    await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t("aiSettingsI18n.disableAction")}"]`)!.click());
    expect(mocks.setEnabled).toHaveBeenCalledWith(false);
    expect(host.textContent).toContain(i18n.t("aiSettingsI18n.disabled"));
  });

  it.each([
    [{ enabled: true, valid: true, message: "服务端消息" }, "proxyEnabled", "proxyEnabledMessage"],
    [{ enabled: true, valid: false, message: "服务端消息" }, "proxyInvalid", "proxyInvalidMessage"],
  ])("localizes the corresponding proxy state (%j)", async (status, label, message) => {
    mocks.proxyStatus.mockResolvedValue(status);
    await act(async () => root.render(<AISettingsReliabilityShell />));
    expect(host.textContent).toContain(i18n.t(`aiSettingsI18n.${label}`));
    expect(host.textContent).toContain(i18n.t(`aiSettingsI18n.${message}`));
    expect(host.textContent).not.toContain("服务端消息");
  });
});
