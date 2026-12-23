import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-sync-diag-"));
process.env.DB_PATH = path.join(dir, "sync-diag.db");
process.env.ELECTRON_USER_DATA = dir;

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test("personalAttachmentDiagnostics summarizes attachment states and sanitizes unknown error text", async () => {
  const { getDb } = await import("../src/db/schema.js");
  const { personalAttachmentDiagnostics } = await import("../src/sync/attachments.js");
  const db = getDb();

  const seedAttachment = (options: {
    userId: string;
    noteId: string;
    workspaceId?: string | null;
    path?: string;
    state?: {
      profileId: string | null;
      status: string;
      remoteOnly: number;
      remoteConfirmed?: number;
      retryCount?: number;
      lastError?: string | null;
    } | null;
  }) => {
    const id = randomUUID();
    db.prepare(`INSERT INTO attachments (id, noteId, userId, workspaceId, filename, mimeType, size, path, hash)
      VALUES (?, ?, ?, ?, ?, 'image/png', 128, ?, 'abc')`).run(
      id,
      options.noteId,
      options.userId,
      options.workspaceId ?? null,
      "secret-photo.png",
      options.path ?? `2026/12/${id}.png`,
    );
    if (options.state === null) {
      // 模拟早于同步触发器建库/导入残留的未纳管附件
      db.prepare("DELETE FROM attachment_sync_state WHERE attachmentId = ?").run(id);
    } else if (options.state) {
      db.prepare(`INSERT OR REPLACE INTO attachment_sync_state
        (attachmentId, profileId, status, remoteOnly, remoteConfirmed, retryCount, lastError)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
        id,
        options.state.profileId,
        options.state.status,
        options.state.remoteOnly,
        options.state.remoteConfirmed ?? 0,
        options.state.retryCount ?? 0,
        options.state.lastError ?? null,
      );
    }
    return id;
  };

  try {
    const user = "diag-owner";
    const otherUser = "diag-other";
    const profileId = randomUUID();
    const oldProfileId = randomUUID();
    const nb = randomUUID();
    const wsNb = randomUUID();
    const note = randomUUID();
    const trashedNote = randomUUID();
    const wsNote = randomUUID();
    const otherNote = randomUUID();

    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(user, user);
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(otherUser, otherUser);
    db.prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, '个人')").run(nb, user);
    db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES ('ws-1', '秘密团队', ?)").run(user);
    db.prepare("INSERT INTO notebooks (id, userId, workspaceId, name) VALUES (?, ?, 'ws-1', '团队目录')").run(wsNb, user);
    db.prepare("INSERT INTO notes (id, userId, notebookId, title, content, contentText) VALUES (?, ?, ?, '我的秘密笔记', '{}', '')").run(note, user, nb);
    db.prepare("INSERT INTO notes (id, userId, notebookId, title, content, contentText, isTrashed) VALUES (?, ?, ?, '已删', '{}', '', 1)").run(trashedNote, user, nb);
    db.prepare("INSERT INTO notes (id, userId, notebookId, workspaceId, title, content, contentText) VALUES (?, ?, ?, 'ws-1', '团队笔记', '{}', '')").run(wsNote, user, wsNb);
    db.prepare("INSERT INTO notes (id, userId, notebookId, title, content, contentText) VALUES (?, ?, ?, '他人', '{}', '')").run(otherNote, otherUser, nb);

    // 1. 无 sync_state 的历史附件（untracked）
    seedAttachment({ userId: user, noteId: note, state: null });
    // 2. 绑在旧 profile 上的附件（otherProfile）
    seedAttachment({ userId: user, noteId: note, state: { profileId: oldProfileId, status: "pending", remoteOnly: 0 } });
    // 3. 本地未核实的旧 synced 附件
    seedAttachment({ userId: user, noteId: note, state: { profileId, status: "synced", remoteOnly: 0, remoteConfirmed: 0 } });
    // 4. 本地已确认附件
    seedAttachment({ userId: user, noteId: note, state: { profileId, status: "synced", remoteOnly: 0, remoteConfirmed: 1 } });
    // 5. 本地上传失败，含私密路径原文 → 必须归类为 UNKNOWN
    seedAttachment({
      userId: user,
      noteId: note,
      state: { profileId, status: "failed", remoteOnly: 0, lastError: "ENOENT: /Users/alice/secret/photo.png" },
    });
    // 6. 远端待下载（活跃）
    seedAttachment({
      userId: user,
      noteId: note,
      path: "pending-sync:a",
      state: { profileId, status: "pending", remoteOnly: 1, retryCount: 1, lastError: "BLOB_NOT_READY" },
    });
    // 7. 远端延后下载（retryCount >= 3）
    seedAttachment({
      userId: user,
      noteId: note,
      path: "pending-sync:b",
      state: { profileId, status: "pending", remoteOnly: 1, retryCount: 4, lastError: "BLOB_NOT_READY" },
    });
    // 8. 远端磁盘缺失
    seedAttachment({
      userId: user,
      noteId: note,
      state: { profileId, status: "failed", remoteOnly: 1, lastError: "LOCAL_FILE_MISSING" },
    });

    // 不应计入个人诊断的记录：回收站、团队空间、其他用户
    seedAttachment({ userId: user, noteId: trashedNote, state: null });
    seedAttachment({ userId: user, noteId: wsNote, workspaceId: "ws-1", state: null });
    seedAttachment({ userId: otherUser, noteId: otherNote, state: null });

    const diag = personalAttachmentDiagnostics(db, { profileId, userId: user });

    assert.equal(diag.totalNotes, 1);
    assert.equal(diag.totalAttachments, 8);
    assert.equal(diag.untracked, 1);
    assert.equal(diag.otherProfile, 1);
    assert.equal(diag.placeholderPaths, 2);
    assert.equal(diag.storageDriver, "local");
    assert.deepEqual(diag.byState, {
      localOnly: 0,
      localPending: 0,
      localUploading: 0,
      localFailed: 1,
      localUnconfirmed: 1,
      localConfirmed: 1,
      remotePending: 1,
      remoteDeferred: 1,
      remoteFailed: 0,
      remoteLocalMissing: 1,
      remoteSynced: 0,
    });
    assert.deepEqual(diag.errorBreakdown, {
      BLOB_NOT_READY: 2,
      LOCAL_FILE_MISSING: 1,
      UNKNOWN: 1,
    });
    assert.equal(JSON.stringify(diag).includes("/Users/alice"), false);
    assert.equal(JSON.stringify(diag).includes("secret-photo"), false);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
});
