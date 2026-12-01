import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getDb } from "../src/db/schema";
import {
  getNowenPackageExportDownload,
  getNowenPackageExportJob,
  startNowenPackageExportJob,
} from "../src/services/nowenPackageExportJobs";
import {
  getNowenPackageImportJob,
  startNowenPackageImportJob,
} from "../src/services/nowenPackageImportJobs";

describe("Nowen package export jobs", () => {
  it("tracks export progress to ready and enforces user ownership on status and download", async () => {
    const db = getDb();
    const userA = `export-job-user-a-${Date.now()}`;
    const userB = `export-job-user-b-${Date.now()}`;
    const nbId = `nb-${Date.now()}`;
    const noteId = `note-${Date.now()}`;

    db.prepare(`INSERT OR IGNORE INTO users (id, username, passwordHash, role) VALUES (?, ?, 'hash', 'user')`).run(userA, userA);
    db.prepare(`INSERT OR IGNORE INTO users (id, username, passwordHash, role) VALUES (?, ?, 'hash', 'user')`).run(userB, userB);
    db.prepare(`INSERT INTO notebooks (id, userId, name) VALUES (?, ?, 'Export Notebook')`).run(nbId, userA);
    db.prepare(`INSERT INTO notes (id, userId, notebookId, title, content, contentFormat) VALUES (?, ?, ?, 'Hello', '# Hi', 'markdown')`).run(noteId, userA, nbId);

    const started = startNowenPackageExportJob({ userId: userA, workspaceId: null });
    assert.ok(started.jobId);
    assert.equal(started.phase, "preparing");

    // 跨用户访问必须被拒绝（返回 null / not_found）
    assert.equal(getNowenPackageExportJob(started.jobId, userB), null);
    assert.deepEqual(getNowenPackageExportDownload(started.jobId, userB), { status: "not_found" });

    // 等待异步导出完成
    let status = getNowenPackageExportJob(started.jobId, userA);
    for (let i = 0; i < 60 && status && status.phase !== "ready" && status.phase !== "error"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      status = getNowenPackageExportJob(started.jobId, userA);
    }

    assert.ok(status);
    assert.equal(status.phase, "ready");
    assert.equal(status.percent, 100);
    assert.equal(status.stats?.notes, 1);

    const dl = getNowenPackageExportDownload(started.jobId, userA);
    assert.equal(dl.status, "ready");
    if (dl.status === "ready") {
      assert.ok(dl.buffer.length > 0);
      assert.ok(dl.filename.endsWith(".nowen.zip"));
    }

    // 即使完成后，跨用户下载仍必须被拒绝
    assert.deepEqual(getNowenPackageExportDownload(started.jobId, userB), { status: "not_found" });

    // 使用刚导出的 .nowen.zip 验证异步导入任务进度与跨用户权限隔离
    assert.equal(dl.status, "ready");
    if (dl.status === "ready") {
      const importJob = startNowenPackageImportJob(dl.buffer, { userId: userA, workspaceId: null, importMode: "new-root" });
      assert.ok(importJob.jobId);
      assert.equal(getNowenPackageImportJob(importJob.jobId, userB), null);

      let importStatus = getNowenPackageImportJob(importJob.jobId, userA);
      for (let i = 0; i < 60 && importStatus && importStatus.phase !== "done" && importStatus.phase !== "error"; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        importStatus = getNowenPackageImportJob(importJob.jobId, userA);
      }
      assert.ok(importStatus);
      assert.equal(importStatus.phase, "done");
      assert.equal(importStatus.percent, 100);
      assert.equal(importStatus.result?.success, true);
      assert.equal(getNowenPackageImportJob(importJob.jobId, userB), null);
    }
  });
});
