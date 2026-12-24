import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import zhCN from "../../i18n/locales/zh-CN.json";
import zhTW from "../../i18n/locales/zh-TW.json";
import en from "../../i18n/locales/en.json";
import ja from "../../i18n/locales/ja.json";
import ko from "../../i18n/locales/ko.json";
import KnowledgeTreePermissionsDialog from "../KnowledgeTreePermissionsDialog";
import type { KnowledgeTreeNode, EffectiveKnowledgeAccess } from "@/lib/knowledgeTreeApi";

const locales = { "zh-CN": zhCN, "zh-TW": zhTW, en, ja, ko };
const access: EffectiveKnowledgeAccess = {
  nodeId: "synthetic-node", rolePreset: "admin", source: "owner", sourceNodeId: null,
  capabilities: { canView: true, canComment: true, canCreate: true, canEdit: true, canDelete: true, canMove: true, canDownload: true, canReshare: true, canManageMembers: true }
};
const fixture = { id: "synthetic-node", title: "原始目录名", workspaceId: null, access } as KnowledgeTreeNode;
const mocks = vi.hoisted(() => ({
  getPermissions: vi.fn(), setPermission: vi.fn(), setAccessMode: vi.fn(), clearPermission: vi.fn(),
  getEffectivePermission: vi.fn(), getWorkspaceMembers: vi.fn(), getWorkspaceGroups: vi.fn(),
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: mocks }));
vi.mock("@/lib/api", () => ({ api: { getMe: async () => ({ id: "synthetic-owner", username: "owner" }), getWorkspaceMembers: mocks.getWorkspaceMembers, getWorkspaceGroups: mocks.getWorkspaceGroups } }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/components/ui/confirm", () => ({ confirm: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("Knowledge tree permissions localization", () => {
  afterEach(() => { vi.clearAllMocks(); });
  it.each(Object.entries(locales))("renders the dialog in %s without changing the user's node name", async (language, messages) => {
    mocks.getPermissions.mockResolvedValue({ direct: [], inheritsFromParent: null, accessMode: "inherit", isExplicit: false, currentUserAccess: access });
    const instance = createInstance();
    await instance.use(initReactI18next).init({
      lng: "zh-CN", fallbackLng: false, interpolation: { escapeValue: false },
      resources: Object.fromEntries(Object.entries(locales).map(([key, translation]) => [key, { translation }])),
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(<I18nextProvider i18n={instance}><KnowledgeTreePermissionsDialog node={fixture} onClose={() => {}} onChanged={vi.fn()} /></I18nextProvider>);
      });
      await act(async () => { await instance.changeLanguage(language); });
      const dialog = document.body.querySelector('[data-knowledge-tree-permissions-dialog="true"]')!;
      const expected = messages.knowledgeTreePermissions;
      for (const label of [expected.title, expected.inheritWorkspaceTitle, expected.inherit, expected.restricted,
        expected.rules, expected.addMember, expected.emptyInheritTitle, expected.emptyInheritHint, expected.roleHelp,
        expected.roles.readonly, expected.roleDescriptions.readonly]) {
        expect(dialog.textContent).toContain(label);
      }
      expect(dialog.textContent).toContain(fixture.title);
      if (language === "en" || language === "ko") {
        expect(dialog.textContent?.replace(fixture.title, "")).not.toMatch(/[\p{Script=Han}]/u);
      }
      expect(mocks.setPermission).not.toHaveBeenCalled();
      expect(mocks.setAccessMode).not.toHaveBeenCalled();
      expect(mocks.clearPermission).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
  it("renders structured effective-permission diagnosis in English rather than raw Chinese explanation", async () => {
    const workspaceFixture = { ...fixture, workspaceId: "synthetic-workspace" };
    mocks.getPermissions.mockResolvedValue({ direct: [], inheritsFromParent: null, accessMode: "inherit", isExplicit: false, currentUserAccess: access });
    mocks.getWorkspaceMembers.mockResolvedValue([{ userId: "other-user", username: "other", role: "viewer" }]);
    mocks.getWorkspaceGroups.mockResolvedValue([]);
    mocks.getEffectivePermission.mockResolvedValue({ user: { id: "other-user", username: "other", displayName: null }, workspaceRole: "viewer", effective: { ...access, rolePreset: "editor", source: "direct" }, sourceNodeTitle: null, explanation: "来自当前节点的独立授权（预设：editor），覆盖工作区默认角色" });
    const instance = createInstance();
    await instance.use(initReactI18next).init({ lng: "en", fallbackLng: false, resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<I18nextProvider i18n={instance}><KnowledgeTreePermissionsDialog node={workspaceFixture} onClose={() => {}} onChanged={vi.fn()} /></I18nextProvider>));
      const dialog = document.body.querySelector('[data-knowledge-tree-permissions-dialog="true"]')!;
      const diagnose = Array.from(dialog.querySelectorAll("button")).find(button => button.textContent?.includes(en.knowledgeTreePermissions.diagnosis))!;
      await act(async () => diagnose.click());
      expect(dialog.textContent).toContain("Direct permission on the current node (preset: Editor), overriding the default workspace role");
      expect(dialog.textContent).not.toContain("来自当前节点的独立授权");
      expect(dialog.querySelector('[aria-label="Edit: Allowed"]')).toBeTruthy();
      expect(mocks.setPermission).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
