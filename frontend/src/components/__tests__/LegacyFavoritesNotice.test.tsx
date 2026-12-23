// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";
import { setLegacyFavoritesSource } from "@/lib/legacyFavoritesPrompt";
import { toast } from "@/lib/toast";
import { LegacyFavoritesNotice } from "../noteList/LegacyFavoritesNotice";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string, values?: { count?: number }) => values?.count === undefined ? key : `${key}:${values.count}` }) }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }));

let root: Root, host: HTMLDivElement;
let pending: Array<{ id: string; title: string }>;
const decide = vi.fn<[string[], boolean], Promise<void>>(async (ids) => { pending = pending.filter((note) => !ids.includes(note.id)); });
const onAdded = vi.fn();
const render = (refreshToken = 0, scope = "a|personal") => act(async () => root.render(<LegacyFavoritesNotice scope={scope} refreshToken={refreshToken} onAdded={onAdded} />));
const notice = () => host.querySelector("[data-legacy-favorites]");
const press = (label: string) => act(async () => Array.from(host.querySelectorAll("button")).find((item) => item.textContent?.startsWith(label))!.click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  pending = [{ id: "1", title: "甲" }, { id: "2", title: "乙" }];
  setLegacyFavoritesSource({ list: async () => pending, decide });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); setLegacyFavoritesSource(null); vi.unstubAllGlobals(); });

describe("旧版手机收藏提示", () => {
  it("点开能看到标题，返回键先关闭名单而不离开收藏", async () => {
    await render();
    expect(notice()?.textContent).toContain("legacyFavorites.message:2");
    expect(host.textContent).not.toContain("甲");
    await press("legacyFavorites.message");
    expect(host.textContent).toContain("甲");
    await act(async () => { expect(consumeMobileBack()).toBe(true); });
    expect(host.textContent).not.toContain("甲");
    expect(notice()).not.toBeNull();
    expect(consumeMobileBack()).toBe(false);
  });

  it.each([["legacyFavorites.addAll", true], ["legacyFavorites.ignore", false]] as const)("DCC-002: 选择 %s 后提示消失，刷新也不再出现", async (label, add) => {
    await render();
    await press(label);
    expect(decide.mock.calls).toEqual([[["1", "2"], add]]);
    expect(onAdded).toHaveBeenCalledTimes(add ? 1 : 0);
    expect(notice()).toBeNull();
    await render(1);
    expect(notice()).toBeNull();
  });

  it("处理失败时保留提示并说明，可以重试", async () => {
    decide.mockRejectedValueOnce(new Error("disk full"));
    await render();
    await press("legacyFavorites.addAll");
    expect(toast.error).toHaveBeenCalledWith("legacyFavorites.failed");
    expect(notice()).not.toBeNull();
  });

  it("DCC-006: 换账号或空间后不显示上一个的名单，网页和仅此设备模式没有提示", async () => {
    await render();
    pending = [];
    await render(0, "b|personal");
    expect(notice()).toBeNull();
    setLegacyFavoritesSource(null);
    await render(1, "b|personal");
    expect(notice()).toBeNull();
  });
});
