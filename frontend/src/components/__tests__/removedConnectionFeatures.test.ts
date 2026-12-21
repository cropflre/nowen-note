import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relativePath), "utf8");
}

describe("已移除的连接与迁移功能", () => {
  it("不再暴露连接与迁移入口或全局连接中心", () => {
    const navRailSource = readSource("src/components/NavRail.tsx");
    const mainSource = readSource("src/main.tsx");
    const loginSource = readSource("src/components/LoginPage.tsx");

    expect(navRailSource).not.toContain("连接与账号");
    expect(navRailSource).not.toContain("迁移数据");
    expect(navRailSource).not.toContain("连接 NAS / 云端");
    expect(navRailSource).not.toContain("SERVER_CONNECTION_CENTER_OPEN_EVENT");
    expect(mainSource).not.toContain("ServerConnectionCenter");
    expect(loginSource).not.toContain("profileCredentialVault");
    expect(loginSource).not.toContain("PendingProfileReauthentication");
  });

  it("删除连接中心及其专用客户端模块", () => {
    for (const relativePath of [
      "src/components/ServerConnectionCenter.tsx",
      "src/lib/serverProfiles.ts",
      "src/lib/profileCredentialVault.ts",
      "src/lib/serverMigrationV2.ts",
    ]) {
      expect(fs.existsSync(path.resolve(process.cwd(), relativePath))).toBe(false);
    }
  });

  it("删除侧栏账号弹层并保留退出和本地恢复能力", () => {
    const navRailSource = readSource("src/components/NavRail.tsx");
    const dataManagerSource = readSource("src/components/DataManager.tsx");

    expect(navRailSource).not.toContain("accountMenuOpen");
    expect(navRailSource).not.toContain("sidebar.accountMenu");
    expect(navRailSource).not.toContain("当前服务器");
    expect(navRailSource).not.toContain("handleDesktopResetLocalAuth");
    expect(navRailSource).toContain("const handleLogout = useCallback");
    expect(navRailSource).toContain("onClick={handleLogout}");
    expect(navRailSource).toContain("const handleSwitchToLocal = useCallback");
    expect(navRailSource).toContain("onClick={handleSwitchToLocal}");
    expect(navRailSource).toContain("switchDesktopToFull");
    expect(dataManagerSource).toContain("resetDesktopLocalAuth");
  });

  it("版本冲突不再出现在数据管理同步卡片中", () => {
    const dataManagerSource = readSource("src/components/DataManager.tsx");
    const editorSource = readSource("src/components/EditorPane.tsx");
    const draftSource = readSource("src/components/editorPane/useDraftRecovery.ts");
    const syncRuntimeSource = readSource("src/components/OfflineSyncRuntime.tsx");
    const syncEngineSource = readSource("src/lib/syncEngine.ts");

    expect(dataManagerSource).not.toContain("待处理冲突");
    expect(dataManagerSource).not.toContain("版本冲突待人工处理");
    expect(dataManagerSource).not.toContain("版本冲突未自动覆盖");
    const syncSettingsSource = readSource("src/components/settings/SyncSettingsTab.tsx");
    expect(syncSettingsSource).toContain("<MobileSyncSettings");
    expect(syncSettingsSource).toContain("<ConflictCenter");
    expect(syncSettingsSource).toContain("fetchSyncDiagnostics");
    expect(editorSource).not.toContain("offlineQueue:conflict");
    expect(editorSource).not.toContain("offlineVersionConflict");
    expect(fs.existsSync(path.resolve(process.cwd(), "src/components/common/OfflineIndicator.tsx"))).toBe(false);
    expect(syncRuntimeSource).not.toContain("处理冲突");
    expect(syncRuntimeSource).not.toContain("请选择保留此设备内容");
    expect(syncRuntimeSource).not.toContain("NOTE_CONFLICT_AUTO_RESOLVED_EVENT");
    expect(editorSource).toContain("useDraftRecovery(");
    expect(draftSource).not.toContain("offlineQueue:conflict");
    expect(draftSource).not.toContain("offlineVersionConflict");
    expect(draftSource).toContain("NOTE_CONFLICT_AUTO_RESOLVED_EVENT");
    expect(draftSource).toContain("handleAutoResolvedConflict");
    expect(draftSource).toContain("persistPendingConflictSnapshot");
    expect(draftSource).toContain("editorHandle.discardPending?.()");
    expect(draftSource).toContain("preserveNoteSyncConflictSnapshot");
    expect(syncEngineSource).not.toContain("请在同步状态面板处理");
  });

  it("删除完整离线副本功能但保留断网写入和旧客户端兼容", () => {
    const settingsSource = readSource("src/components/SettingsModal.tsx");
    const runtimeSource = readSource("src/components/OfflineSyncRuntime.tsx");
    const networkSource = readSource("src/hooks/useNetworkStatus.ts");
    const syncEngineSource = readSource("src/lib/syncEngine.ts");
    const backendSource = fs.readFileSync(
      path.resolve(process.cwd(), "../backend/src/index.ts"),
      "utf8",
    );

    expect(settingsSource).not.toContain("OfflineSyncSettings");
    expect(settingsSource).not.toContain('id: "offlineSync"');
    expect(fs.existsSync(path.resolve(process.cwd(), "src/components/settings/OfflineSyncSettings.tsx"))).toBe(false);
    expect(fs.existsSync(path.resolve(process.cwd(), "src/lib/offlineWorkspaceSync.ts"))).toBe(false);
    expect(runtimeSource).not.toContain("offlineWorkspaceSync");
    expect(networkSource).not.toContain("offlineWorkspaceSync");
    expect(networkSource).toContain("syncNow");
    expect(syncEngineSource).toContain('from "@/lib/offlineQueue"');
    expect(syncEngineSource).not.toContain("offlineWorkspaceSync");
    expect(backendSource).toContain('app.route("/api/offline-sync", offlineSyncRouter)');
  });
});
