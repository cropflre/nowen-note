import { describe, expect, it } from "vitest";
import { buildSyncDiagnosticReport } from "../syncDiagnosticReport";
import type { SyncDiagnostics, SyncSettingsResponse } from "../syncLocalApi";

describe("buildSyncDiagnosticReport", () => {
  it("builds a rich developer-ready report while stripping private URLs, workspace names and raw error strings", () => {
    const settings: SyncSettingsResponse = {
      mode: "server",
      activeProfile: {
        id: "prof-1",
        name: "飞牛 NAS",
        serverUrl: "http://192.168.0.252:3501/secret-path?token=abc",
        enabled: true,
      },
      profiles: [{
        id: "prof-1",
        name: "飞牛 NAS",
        serverUrl: "http://192.168.0.252:3501/secret-path?token=abc",
        enabled: true,
      }],
      localNoteCount: 312,
      authorized: true,
      authorizationState: "ready",
      engineRunning: true,
    };
    const diagnostics: SyncDiagnostics = {
      profileId: "prof-1",
      serverUrl: "http://192.168.0.252:3501/secret-path?token=abc",
      deviceId: "dev-123",
      lastSeenAt: "2026-12-23 01:32:59",
      localCursor: 16273,
      lastSyncAt: "2026-12-23 01:32:59",
      lastError: "RAW_SECRET_PATH /Users/me/notes.db",
      lastErrorDiagnostic: {
        stage: "pull",
        step: "blob",
        reason: "BLOB_NOT_READY",
        entityType: "attachment",
        entityId: "att-1",
      },
      pendingMutations: 1,
      pendingAttachments: 3063,
      attachmentUploads: { pending: 10, failed: 1, unconfirmed: 20, lastError: "NETWORK_UNAVAILABLE" },
      attachmentDiagnostics: {
        totalNotes: 312,
        totalAttachments: 6082,
        untracked: 2,
        otherProfile: 0,
        placeholderPaths: 3063,
        storageDriver: "local",
        byState: {
          localOnly: 0,
          localPending: 10,
          localUploading: 0,
          localFailed: 1,
          localUnconfirmed: 20,
          localConfirmed: 2988,
          remotePending: 549,
          remoteDeferred: 2514,
          remoteFailed: 0,
          remoteLocalMissing: 0,
          remoteSynced: 0,
        },
        errorBreakdown: { BLOB_NOT_READY: 2514 },
      },
      localDatabase: { sizeBytes: 12_345_678 },
      offline: {
        supported: true,
        scopeKey: "personal",
        contentState: "ready",
        verifiedSequence: 16273,
        verifiedAt: "2026-12-23 01:32:59",
        attachments: {
          total: 6082,
          available: 3019,
          pendingDownloads: 3063,
          deferredDownloads: 2514,
          failedDownloads: 0,
          deferredFailedDownloads: 0,
          missingFiles: 0,
        },
        fullyAvailable: false,
        verificationPending: false,
      },
      engineRunning: true,
      engineStatus: {
        state: "idle",
        phase: "idle",
        remoteSequence: 16273,
        retryCount: 0,
        lastPushAt: "2026-12-23 01:32:58",
        lastPullAt: "2026-12-23 01:32:59",
      },
      authorized: true,
      conflictCount: 0,
      pendingSample: [{
        scopeKey: "personal",
        entityType: "attachment",
        entityId: "att-9",
        operation: "upsert",
        status: "failed",
        retryCount: 3,
        lastError: "http://192.168.0.252:3501 refused",
        createdAt: "2026-12-23 01:10:00",
      }],
      scopes: [{
        profileId: "prof-1",
        scopeKey: "workspace:ws-1",
        workspaceId: "ws-1",
        workspaceName: "机密财务团队",
        role: "editor",
        canWrite: 1,
        accessFingerprint: "fp-secret",
        accessStatus: "active",
        pendingMutations: 2,
        conflictCount: 0,
        updatedAt: "2026-12-23 01:30:00",
      }],
    };

    const report = buildSyncDiagnosticReport({
      diagnostics,
      settings,
      appVersion: "1.6.7",
      runtime: "desktop",
      online: true,
      timezone: "Asia/Shanghai",
      collectedAt: "2026-12-23T01:35:00.000Z",
    });

    expect(report.format).toBe("nowen-sync-diagnostics");
    expect(report.formatVersion).toBe(2);
    expect(report.timezone).toBe("Asia/Shanghai");
    expect(report.client).toEqual({ appVersion: "1.6.7", runtime: "desktop", online: true });
    expect(report.sync).toEqual({
      mode: "server",
      authorized: true,
      authorizationState: "ready",
      profileCount: 1,
      localNoteCount: 312,
      serverProtocol: "http:",
      serverHostKind: "lan",
    });
    expect(report.engine).toMatchObject({ running: true, state: "idle", phase: "idle", remoteSequence: 16273 });
    expect(report.offline).toMatchObject({
      supported: true,
      contentState: "ready",
      fullyAvailable: false,
      localDatabaseBytes: 12_345_678,
    });
    // 兼容原有顶层字段
    expect(report.deviceId).toBe("dev-123");
    expect(report.attachmentUploads).toEqual(diagnostics.attachmentUploads);
    expect(report.offlineAttachments).toEqual(diagnostics.offline?.attachments);
    expect(report.attachmentDiagnostics?.totalAttachments).toBe(6082);
    expect(report.attachmentDiagnostics?.errorBreakdown).toEqual({ BLOB_NOT_READY: 2514 });
    // 非白名单错误码统一脱敏
    expect(report.lastError).toBe("UNKNOWN");
    expect(report.pendingSample[0]?.lastError).toBe("UNKNOWN");
    // 绝不泄露私密信息
    const text = JSON.stringify(report);
    expect(text).not.toContain("192.168.0.252");
    expect(text).not.toContain("secret-path");
    expect(text).not.toContain("机密财务团队");
    expect(text).not.toContain("fp-secret");
    expect(text).not.toContain("/Users/me");
  });
});
