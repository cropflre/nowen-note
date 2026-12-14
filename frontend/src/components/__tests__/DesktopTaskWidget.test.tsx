import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@/types";
import DesktopTaskWidget from "../tasks/DesktopTaskWidget";

const tasksApi = vi.hoisted(() => ({ getTasks: vi.fn(), createTask: vi.fn(), updateTask: vi.fn() }));
vi.mock("@/lib/api.impl", () => ({
  confirmedTaskApi: tasksApi,
  getCurrentWorkspace: () => "personal",
  getServerUrl: () => "http://127.0.0.1:3000",
}));
vi.mock("@/lib/authSession", () => ({
  getAccessToken: () => "token",
  isSameAuthSession: () => true,
}));
vi.mock("@/lib/realtime", () => ({ realtime: { on: () => () => {} } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const pendingTask: Partial<Task> = { id: "t1", title: "待完成任务", status: "todo", isCompleted: 0 };

describe("DesktopTaskWidget", () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.resetAllMocks();
    tasksApi.getTasks.mockResolvedValue([pendingTask]);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<DesktopTaskWidget initialPinned onPinChange={async (enabled) => enabled} onClose={() => {}} />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("DCC-002: keeps a rejected draft and removes a task only after completion is confirmed", async () => {
    const input = container.querySelector("input")!;
    const form = input.form!;
    const enterDraft = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const completion = container.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    tasksApi.createTask.mockRejectedValueOnce(new Error("rejected write"));
    await act(async () => {
      enterDraft.call(input, "保留草稿");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { form.requestSubmit(); });
    expect(tasksApi.createTask).toHaveBeenCalledWith({ title: "保留草稿" });
    expect(input.value).toBe("保留草稿");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("tasks.toast.createFailed");

    let finish!: (value: { task: Partial<Task>; generatedTask: null }) => void;
    tasksApi.updateTask.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await act(async () => { completion.click(); completion.click(); });
    expect(tasksApi.updateTask).toHaveBeenCalledTimes(1);
    expect(tasksApi.updateTask).toHaveBeenCalledWith("t1", { isCompleted: 1 });
    expect(completion.isConnected).toBe(true);
    expect(completion.getAttribute("aria-checked")).toBe("false");
    expect(completion.getAttribute("aria-busy")).toBe("true");

    const committed = { ...pendingTask, isCompleted: 1, status: "done" } as const;
    tasksApi.getTasks.mockResolvedValueOnce([committed]);
    await act(async () => { finish({ task: committed, generatedTask: null }); });
    expect(completion.isConnected).toBe(false);
  });
});
