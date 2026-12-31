import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import LocalCliPanel from "../LocalCliPanel";
import { extractContentChunks } from "@/lib/api/aiStream";

const mocks = vi.hoisted(() => ({ detectCli: vi.fn(), cliModels: vi.fn(async () => ({ models: [] as {id:string;name:string}[] })), cliAuth: vi.fn(), saveCli: vi.fn(), testCli: vi.fn() }));
vi.mock("@/lib/aiProfiles", () => ({ aiProfiles: mocks }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("switching the CLI preserves the selected model and does not generate or edit API profiles", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const config = { enabled: false, tool: "codex" as const, model: "example" };
  mocks.detectCli.mockResolvedValue({ config, tools: ["codex", "claude"] });
  mocks.cliAuth.mockResolvedValue({ state: "signedIn" });
  mocks.saveCli.mockImplementation(async value => ({ config: value }));
  const change = vi.fn();
  window.addEventListener("nowen:ai-profiles-changed", change);
  try {
    await act(async () => root.render(<LocalCliPanel config={config} aiEnabled />));
    const toggle = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(host.querySelectorAll("input[type=radio]:disabled")).toHaveLength(2);
    await act(async () => toggle.click());
    expect(mocks.saveCli).toHaveBeenCalledWith({ ...config, enabled: true });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await act(async () => toggle.click());
    expect(mocks.saveCli).toHaveBeenLastCalledWith(config);
    expect(change).toHaveBeenCalledTimes(2);
    expect(mocks.testCli).not.toHaveBeenCalled();
    mocks.saveCli.mockRejectedValueOnce(new Error("lost connection"));
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(host.querySelector("[role=alert]")?.textContent).toBe("lost connection");
  } finally {
    window.removeEventListener("nowen:ai-profiles-changed", change);
    await act(async () => root.unmount());
    host.remove();
  }
});

it("never turns CLI failures into insertable editor text", () => {
  expect(() => extractContentChunks('{"cliError":"interrupted"}')).toThrow("interrupted");
});

it("authorizes the selected CLI in the browser, supports cancellation and does not change profiles or start generation", async () => {
  vi.clearAllMocks();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const config = { enabled: true, tool: "codex" as const, model: "" };
  mocks.detectCli.mockResolvedValue({ config, tools: ["codex", "claude", "workbuddy"] });
  let canceled = false;
  mocks.cliAuth.mockImplementation((tool, action, signal: AbortSignal) => {
    if (action === "status") return { state: tool === "codex" ? "signedIn" : "signedOut" };
    if (tool === "claude") return new Promise((_, reject) => signal.addEventListener("abort", () => { canceled = true; reject(); }));
    return { state: "signedIn" };
  });
  const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="aiSettingsI18n.cli.login ${name}"]`);
  try {
    await act(async () => root.render(<LocalCliPanel config={config} aiEnabled />));
    expect(button("Codex")).toBeNull();
    await act(async () => button("Claude Code")!.click());
    expect(host.textContent).toContain("cli.waiting");
    await act(async () => host.querySelector<HTMLButtonElement>('[role="status"] button')!.click());
    expect(canceled).toBe(true);
    await act(async () => button("WorkBuddy")!.click());
    expect(mocks.cliAuth).toHaveBeenLastCalledWith("workbuddy", "login", expect.anything());
    expect(host.textContent).toContain("cli.authorized");
    expect(button("WorkBuddy")).toBeNull();
    expect(mocks.testCli).not.toHaveBeenCalled();
    expect(mocks.saveCli).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("offers the signed-in tool's models, preserves unlisted IDs and only saves an explicit selection", async () => {
  vi.clearAllMocks();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const config = { enabled: true, tool: "workbuddy" as const, model: "previous-custom" };
  mocks.detectCli.mockResolvedValue({ config, tools: ["workbuddy", "claude"] });
  mocks.cliAuth.mockImplementation(tool => ({ state: tool === "workbuddy" ? "signedIn" : "signedOut" }));
  mocks.cliModels.mockResolvedValueOnce({ models: [{ id: "deepseek-v4.1-flash", name: "DeepSeek" }] });
  mocks.saveCli.mockImplementation(async value => ({ config: value }));
  try {
    await act(async () => root.render(<LocalCliPanel config={config} aiEnabled />));
    const select = host.querySelector("select")!;
    const pick = async (id: string) => act(async () => {
      select.value = id;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(select.value).toBe("previous-custom");
    expect(select.textContent).toContain("DeepSeek · deepseek-v4.1-flash");
    expect(mocks.cliModels).toHaveBeenCalledTimes(1);
    expect(mocks.cliModels).toHaveBeenCalledWith("workbuddy", expect.anything());
    await pick("deepseek-v4.1-flash");
    expect(mocks.saveCli).not.toHaveBeenCalled();
    const button = (name: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent?.endsWith("." + name))!;
    await act(async () => button("save").click());
    expect(mocks.saveCli).toHaveBeenCalledWith({ ...config, model: "deepseek-v4.1-flash" });
    mocks.cliModels.mockRejectedValueOnce(new Error("failed"));
    await act(async () => button("refreshModels").click());
    expect(host.textContent).toContain("cli.noModels");
    expect(select.value).toBe("deepseek-v4.1-flash");
    await pick("@manual");
    expect(host.querySelector<HTMLInputElement>('[aria-label="aiSettingsI18n.cli.customModel"]')!.value).toBe("deepseek-v4.1-flash");
    await pick("");
    await act(async () => button("save").click());
    expect(mocks.saveCli).toHaveBeenLastCalledWith({ ...config, model: "" });
    expect(mocks.testCli).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
