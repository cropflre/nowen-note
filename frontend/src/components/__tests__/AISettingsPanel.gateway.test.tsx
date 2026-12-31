import React, { act } from "react";
import i18n from "@/i18n";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ list: vi.fn(), available: vi.fn(), update: vi.fn(), discoverModels: vi.fn(), changed: vi.fn(), testDraft: vi.fn(), rememberConnection: vi.fn() }));
vi.mock("@/lib/aiProfiles", () => ({ aiProfiles: mocks, emitAIProfilesChanged: mocks.changed, getAIProfilesScope: () => "session-a" }));
vi.mock("@/lib/aiConnection", () => ({ useAIConnectionAvailable: () => false, rememberAIProfileConnection: mocks.rememberConnection }));
vi.mock("@/components/settings/PluginPromptPackSettingsSection", () => ({ default: () => null }));
vi.mock("@/components/SpeechSettingsPanel", () => ({ default: () => null }));
import AISettingsPanel from "../AISettingsPanel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("AI gateway profile editing", () => {
  let host: HTMLDivElement;
  let root: Root;
  const profile = { id: "gateway", name: "Gateway", provider: "custom", apiUrl: "https://gateway.example/v1", apiKey: "", apiKeySet: false, customHeaders: { "x-session": "****" }, model: "chat-test" };
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.setItem("i18nextLng", "zh-CN");
    await i18n.changeLanguage("zh-CN");
    mocks.list.mockResolvedValue({ profiles: [profile], activeProfileId: profile.id });
    mocks.available.mockImplementation(async () => { const result = await mocks.list(); return { personalProfiles: result.profiles, sharedProfiles: [], active: {scope: "personal", id: result.activeProfileId}, sharedSupported: false, isAdmin: false }; });
    mocks.update.mockResolvedValue({ profile, activeProfileId: profile.id });
    mocks.discoverModels.mockResolvedValue({ models: [{ id: "chat-test", name: "Chat" }] });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); localStorage.clear(); });
  async function input(label: string, value: string) {
    const element = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  async function click(text: string) {
    await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === text)!.click());
  }

  it.each([
    ["doubao", "https://ark.volcengine.com/region:cn-beijing/apikey"],
    ["qwen", "https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key"],
  ])("starts a new %s profile with a link to its official console without reusing credentials", async (id, url) => {
    await act(async () => root.render(<AISettingsPanel />));
    await click("+ " + i18n.t("aiSettingsI18n." + id + "Name"));
    expect(host.querySelector("select")?.value).toBe(id);
    expect(host.querySelector(`a[href="${url}"]`)?.getAttribute("target")).toBe("_blank");
    expect(host.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe("");
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("shows saved Ollama controls and sends the edited settings only for that provider", async () => {
    const saved = { ...profile, provider: "ollama", ollama: { thinking: "off", timeoutSeconds: 90 } };
    mocks.list.mockResolvedValue({ profiles: [saved], activeProfileId: saved.id });
    await act(async () => root.render(<AISettingsPanel />));
    const [provider, thinking, timeout] = host.querySelectorAll("select");
    expect([provider.value, thinking.value, timeout.value]).toEqual(["ollama", "off", "90"]);
    async function change(select: HTMLSelectElement, value: string) {
      await act(async () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
    }
    await change(thinking, "on");
    await change(timeout, "180");
    await click("保存配置");
    expect(mocks.update).toHaveBeenCalledWith(saved.id, expect.objectContaining({ ollama: { thinking: "on", timeoutSeconds: 180 } }));
    await change(provider, "openai");
    expect(host.textContent).not.toContain("生成超时");
  });

  it("reports an Ollama timeout without saving a draft or invalidating the active profile", async () => {
    const saved = { ...profile, provider: "ollama" };
    mocks.list.mockResolvedValue({ profiles: [saved], activeProfileId: saved.id });
    mocks.testDraft.mockRejectedValue(Object.assign(new Error("Timeout"), { code: "AI_UPSTREAM_TIMEOUT" }));
    await act(async () => root.render(<AISettingsPanel />));
    await click("保存并测试");
    expect(mocks.rememberConnection).toHaveBeenCalledWith(saved, "timeout");
    expect(mocks.update).not.toHaveBeenCalled();
    expect(host.textContent).toContain("尚未保存");
  });

  it("keeps advanced settings collapsed and saved values masked on an unchanged save", async () => {
    await act(async () => root.render(<AISettingsPanel />));
    expect(host.querySelector("details")!.open).toBe(false);
    const value = host.querySelector<HTMLInputElement>('input[aria-label="请求头值 1"]')!;
    expect(value.type).toBe("password");
    expect(value.value).toBe("****");
    await click("保存配置");
    expect(mocks.update).toHaveBeenCalledWith(profile.id, expect.objectContaining({ customHeaders: { "x-session": "****" } }));
  });

  it("saves edited header values, supports header-only model discovery and removes headers", async () => {
    await act(async () => root.render(<AISettingsPanel />));
    await input("请求头值 1", "new-session-secret");
    await click("刷新模型");
    expect(mocks.discoverModels).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "", customHeaders: { "x-session": "new-session-secret" } }), profile.id);
    await click("保存配置");
    expect(mocks.update).toHaveBeenLastCalledWith(profile.id, expect.objectContaining({ customHeaders: { "x-session": "new-session-secret" } }));
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="移除请求头 1"]')!.click());
    await click("保存配置");
    expect(mocks.update).toHaveBeenLastCalledWith(profile.id, expect.objectContaining({ customHeaders: {} }));
  });

  it("offers native Anthropic and clears previous gateway credentials when changing provider", async () => {
    await act(async () => root.render(<AISettingsPanel />));
    const select = host.querySelector<HTMLSelectElement>("select")!;
    await act(async () => { select.value = "anthropic"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(host.querySelector<HTMLInputElement>('input[placeholder="https://api.example.com/v1"]')!.value).toBe("https://api.anthropic.com/v1");
    expect(host.querySelector('input[aria-label="请求头值 1"]')).toBeNull();
  });

  it("invalidates a failed test of the saved connection while leaving an unsuccessful draft unsaved", async () => {
    mocks.testDraft.mockRejectedValue(new Error("Test rejected"));
    await act(async () => root.render(<AISettingsPanel />));
    await input("请求头值 1", "incorrect-draft-header");
    await click("保存并测试");
    expect(mocks.rememberConnection).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();

    await input("请求头值 1", "****");
    await click("保存并测试");
    expect(mocks.rememberConnection).toHaveBeenCalledTimes(1);
    expect(mocks.rememberConnection).toHaveBeenCalledWith(profile, false);
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
