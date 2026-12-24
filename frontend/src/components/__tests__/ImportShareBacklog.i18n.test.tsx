// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import WeChatFavoritesImport from "../WeChatFavoritesImport";
import NotebookShareJoinView from "../NotebookShareJoinView";
import RoundTripPermissionExportCenter from "../RoundTripPermissionExportCenter";
import RoundTripPermissionMappingPanel from "../RoundTripPermissionMappingPanel";
import { requestRoundTripPermissionExport } from "@/lib/roundTripPermissionExport";

const mocks = vi.hoisted(() => ({ getShare: vi.fn(), joinShare: vi.fn(), searchUsers: vi.fn() }));
vi.mock("@/lib/api", () => ({
  api: { getNotebookShareInfo: mocks.getShare, joinNotebookShareLink: mocks.joinShare, searchUsers: mocks.searchUsers },
  getCurrentWorkspace: () => null,
}));
vi.mock("@/store/AppContext", () => ({ useAppActions: () => ({}) }));
vi.mock("@/lib/wechatFavoritesImportService", () => ({
  importWeChatFavoritesPackage: vi.fn(), preflightWeChatFavoritesPackage: vi.fn(),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  await i18n.changeLanguage("zh-CN");
});
async function render(component: React.ReactElement) {
  await act(async () => root.render(component));
}

describe("localized import and sharing surfaces", () => {
  it.each(["zh-CN", "zh-TW", "en", "ja", "ko"])("renders WeChat guidance, notebook share and permissions in %s", async (locale) => {
    await i18n.changeLanguage(locale);
    await render(<WeChatFavoritesImport />);
    expect(host.textContent).toContain(i18n.t("wechatImportUi.wechatFavoritesImport"));
    expect(host.textContent).toContain(i18n.t("wechatImportUi.chooseWechatFavoritesZip"));
    await render(<NotebookShareJoinView token="synthetic-token" />);
    expect(host.textContent).toContain(i18n.t("importShareUi.loginJoin"));
    expect(mocks.joinShare).not.toHaveBeenCalled();
    await render(<RoundTripPermissionExportCenter />);
    let request!: Promise<boolean>;
    await act(async () => { request = requestRoundTripPermissionExport("synthetic-space"); });
    expect(document.body.textContent).toContain(i18n.t("importShareUi.exportTitle"));
    const checkbox = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox.checked).toBe(false);
    const decline = Array.from(document.querySelectorAll("button")).find(button => button.textContent?.trim() === i18n.t("importShareUi.withoutPermissions"))!;
    expect(decline).toBeTruthy();
    await act(async () => decline.click());
    await expect(request).resolves.toBe(false);
  });

  it("keeps original account names and permission defaults unchanged", async () => {
    await i18n.changeLanguage("en");
    const setEnabled = vi.fn(), setMappings = vi.fn();
    await render(<RoundTripPermissionMappingPanel inspection={{
      included: true, valid: true, canApply: true, counts: { principals: 1, workspaceMembers: 1, notebookMembers: 0 },
      principals: [{ sourceUserId: "original", username: "原始用户", displayName: "原始姓名", email: null, workspaceRole: "editor", suggestedTarget: null, match: "none" }], issues: [],
    }} enabled={true} onEnabledChange={setEnabled} mappings={{}} onMappingsChange={setMappings} />);
    expect(host.textContent).toContain("原始姓名");
    expect(host.textContent).toContain(i18n.t("importShareUi.restorePermissions"));
    expect(setMappings).not.toHaveBeenCalled();
  });
});
