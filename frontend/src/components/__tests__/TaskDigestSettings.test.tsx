import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import TaskDigestSettings from "../automation/TaskDigestSettings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  listWebhooks: vi.fn(),
  addWebhook: vi.fn(),
  updateWebhook: vi.fn(),
  removeWebhook: vi.fn(),
  save: vi.fn(),
  preview: vi.fn(),
  test: vi.fn(),
}));

vi.mock("@/lib/taskDigestApi", () => ({ taskDigestApi: mocks }));

const events = ["task.digest.morning", "task.digest.evening", "task.due"];
const destination = {
  id: "digest-1",
  url: "https://push.example/hooks?token=SECRET_123",
  events,
  description: "每日任务简报",
  isActive: 1,
};
const other = {
  id: "general-1", url: "https://general.example/all", events: ["*"],
  description: "通用 Webhook", isActive: 1,
};
const config = {
  userId: "owner", morningEnabled: 1, eveningEnabled: 1, dueEnabled: 0,
  morningTime: "09:00", eveningTime: "21:00", timezone: "Asia/Shanghai",
};
let root: Root;
let host: HTMLDivElement;

async function ready() {
  await act(async () => { root.render(<TaskDigestSettings />); });
  await act(async () => { await Promise.resolve(); });
  expect(host.textContent).toContain("推送目的地");
}
function action(name: string): HTMLButtonElement {
  const button = [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === name);
  if (!button) throw new Error("Missing button: " + name);
  return button;
}
async function click(button: HTMLButtonElement) {
  await act(async () => { button.click(); });
}
async function fill(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  vi.clearAllMocks();
  mocks.get.mockResolvedValue(config);
  mocks.listWebhooks.mockResolvedValue([destination, other]);
  mocks.updateWebhook.mockResolvedValue({ ...destination, url: "https://next.example/notify" });
  mocks.removeWebhook.mockResolvedValue({ success: true });
  mocks.addWebhook.mockResolvedValue({ id: "digest-2", secret: "one-time-secret" });
  vi.stubGlobal("confirm", vi.fn(() => true));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  await i18n.changeLanguage("zh-CN");
});

describe("Issue #819 task digest push destination management", () => {
  it("lists dedicated bindings with masked query tokens; never exposes generic hooks for deletion", async () => {
    await ready();
    expect(host.textContent).toContain("1 个专用绑定");
    expect(host.textContent).toContain("push.example/•••?•••");
    expect(host.textContent).not.toContain("SECRET_123");
    expect(host.textContent).not.toContain("/hooks");
    expect(host.textContent).toContain("另有 1 个通用或混合事件 Webhook");
    expect(host.querySelectorAll('ul[aria-label="已绑定的任务简报推送地址"] li')).toHaveLength(1);
    expect(host.textContent).not.toContain("general.example/all");
  });

  it("edits the original webhook URL without recreating its secret or changing event subscriptions", async () => {
    await ready();
    await click(action("修改"));
    const edit = host.querySelector<HTMLInputElement>('input[aria-label="修改 Webhook 接收地址"]')!;
    expect(edit.value).toBe(destination.url);
    await fill(edit, "https://next.example/notify");
    mocks.listWebhooks.mockResolvedValue([{ ...destination, url: "https://next.example/notify" }, other]);
    await click(action("保存修改"));
    expect(mocks.updateWebhook).toHaveBeenCalledWith("digest-1", "https://next.example/notify");
    expect(mocks.removeWebhook).not.toHaveBeenCalled();
    expect(mocks.addWebhook).not.toHaveBeenCalled();
    expect(host.textContent).toContain("签名密钥和事件订阅保持不变");
    expect(host.textContent).toContain("next.example/•••");
  });

  it("rejects invalid URL and cancels unbind without touching persistent data", async () => {
    await ready();
    await click(action("修改"));
    const edit = host.querySelector<HTMLInputElement>('input[aria-label="修改 Webhook 接收地址"]')!;
    await fill(edit, "http://127.0.0.1/receiver");
    await click(action("保存修改"));
    expect(host.textContent).toContain("必须为 HTTPS");
    expect(mocks.updateWebhook).not.toHaveBeenCalled();
    await click(action("取消"));
    vi.stubGlobal("confirm", vi.fn(() => false));
    await click(action("解绑"));
    expect(mocks.removeWebhook).not.toHaveBeenCalled();
  });

  it("removes only the selected task-digest webhook after confirmation and refreshes the list", async () => {
    await ready();
    mocks.listWebhooks.mockResolvedValue([other]);
    await click(action("解绑"));
    expect(window.confirm).toHaveBeenCalledOnce();
    expect(mocks.removeWebhook).toHaveBeenCalledWith("digest-1");
    expect(host.textContent).toContain("已解绑");
    expect(host.textContent).toContain("尚未绑定任务简报的专用接收地址");
    expect(mocks.updateWebhook).not.toHaveBeenCalled();
  });

  it("binds a new destination and shows the newly generated secret only once", async () => {
    await ready();
    await fill(host.querySelector<HTMLInputElement>('input[aria-label="Webhook 接收地址"]')!, "https://new.example/webhook");
    mocks.listWebhooks.mockResolvedValue([destination, { ...destination, id: "digest-2", url: "https://new.example/webhook" }, other]);
    await click(action("绑定新地址"));
    expect(mocks.addWebhook).toHaveBeenCalledWith("https://new.example/webhook");
    expect(host.textContent).toContain("one-time-secret");
    await click(action("我已保存"));
    expect(host.textContent).not.toContain("one-time-secret");
  });
});

describe("Task digest five-language UI", () => {
  const counts = { dueToday: 4, pendingToday: 2, completedDueToday: 2, completedToday: 3, overdue: 1 };

  it("updates title, operation feedback, summary, and form labels on language switch without losing edits", async () => {
    mocks.preview.mockResolvedValue({
      kind: "morning", date: "2026-12-23", timezone: "Asia/Shanghai", counts,
      // The API uses Chinese for outgoing notifications; preview chrome must not show that fallback.
      summary: "今日到期 4 项，待完成 2 项，逾期 1 项",
      tasks: [{ taskId: "task-1", title: "我的任务", dueAt: null, dueDate: null }],
    });
    await ready();
    await click(action("预览早间计划"));
    await fill(host.querySelector<HTMLInputElement>('input[aria-label="Webhook 接收地址"]')!, "http://example.test/hook");
    await click(action("绑定新地址"));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("必须为 HTTPS");
    const labels = [
      ["en", "Daily task digest", "Morning plan", "Delivery destinations", "Webhook delivery address"],
      ["zh-TW", "每日任務簡報", "晨間計畫", "推送目的地", "Webhook 接收位址"],
      ["ja", "毎日のタスクダイジェスト", "朝の計画", "配信先", "Webhook 配信先アドレス"],
      ["ko", "일일 작업 브리핑", "아침 계획", "전송 대상", "Webhook 수신 주소"],
    ] as const;
    for (const [lang, title, morning, destination, inputLabel] of labels) {
      await act(async () => { await i18n.changeLanguage(lang); });
      expect(host.querySelector("section")?.getAttribute("aria-label")).toBe(title);
      expect(host.textContent).toContain(morning);
      expect(host.textContent).toContain(destination);
      expect(host.textContent).toContain(i18n.t("taskDigest.morningSummary", counts));
      expect(host.textContent).toContain("我的任务"); // user content stays unchanged.
      expect(host.querySelector('[role="alert"]')?.textContent).toBe(i18n.t("taskDigest.urlUnsafe"));
      const input = [...host.querySelectorAll("input")].find(node => node.getAttribute("aria-label") === inputLabel);
      expect(input?.value).toBe("http://example.test/hook");
      expect(host.textContent).not.toContain("今日到期 4 项，待完成 2 项，逾期 1 项");
      expect(host.textContent).not.toContain("taskDigest.");
    }
    expect(mocks.addWebhook).not.toHaveBeenCalled();
    expect(mocks.test).not.toHaveBeenCalled();
  });

  it("translates the backend validation error and does not display raw server messages", async () => {
    await ready();
    await act(async () => { await i18n.changeLanguage("en"); });
    mocks.save.mockRejectedValueOnce(new Error("时间或时区格式不正确"));
    await click(action("Save reminder settings"));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Invalid time or time zone format");
    mocks.save.mockRejectedValueOnce(new Error("server error with token SECRET"));
    await click(action("Save reminder settings"));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("The operation failed");
    expect(host.textContent).not.toContain("token SECRET");
  });

  it("has complete matching resource keys and interpolation placeholders in all five languages", () => {
    const base = i18n.getResource("zh-CN", "translation", "taskDigest");
    expect(Object.keys(base).length).toBeGreaterThan(45);
    const vars = (value: string) => (value.match(/{{[^}]+}}/g) || []).sort();
    for (const language of ["zh-CN", "zh-TW", "en", "ja", "ko"]) {
      const copy = i18n.getResource(language, "translation", "taskDigest");
      expect(Object.keys(copy).sort()).toEqual(Object.keys(base).sort());
      for (const key of Object.keys(base)) {
        expect(typeof copy[key]).toBe("string");
        expect(copy[key].trim()).not.toBe("");
        expect(vars(copy[key])).toEqual(vars(base[key]));
      }
    }
  });
});
