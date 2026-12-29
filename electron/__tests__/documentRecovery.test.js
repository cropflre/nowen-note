"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRecoveryStore } = require("../documentRecovery");
const { createDocumentPreferencesStore, getFileAssociationSummary } = require("../documentPreferences");
const { makeDocumentKey, sha256Hex, isDocument, normalizeDocumentInput, openDocumentAsync, writeExclusiveCopyAsync } = require("../externalDocument");

function mkTempDir(t, prefix = "nowen-doc-rec-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("D01: 严格路径与 URI 校验拒绝远端 URI、选项参数、非文件及目录穿越相对图", async t => {
  const dir = mkTempDir(t);
  const specialName = "笔记 #1 %20 🚀 空格.md";
  const file = path.join(dir, specialName);
  fs.writeFileSync(file, "# 标题\n\n![图](./imgs/ok.png)\n");
  fs.mkdirSync(path.join(dir, "imgs"));
  fs.writeFileSync(path.join(dir, "imgs", "ok.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const outside = path.join(dir, "..", "secret.png");

  // 拒绝非法 URI、选项标志、控制字符、远端 file URI、目录
  for (const bad of [
    "-flag.md",
    "--open.md",
    "http://evil.example/a.md",
    "https://evil.example/a.pdf",
    "javascript:alert(1).md",
    "data:text/plain,a.md",
    "file://remote-host/share/a.md",
    "file:///tmp/a.md?query=1",
    "file:///tmp/a.md#hash",
    "a\0b.md",
    "",
    123,
  ]) {
    assert.equal(isDocument(bad), false, `should reject ${String(bad)}`);
  }

  // 支持中文/空格/#/%/emoji 和本地 file:// URI
  assert.equal(normalizeDocumentInput(file), file);
  const fileUri = require("node:url").pathToFileURL(file).href;
  assert.equal(normalizeDocumentInput(fileUri), file);

  // 拒绝目录
  const subDir = path.join(dir, "folder.md");
  fs.mkdirSync(subDir);
  await assert.rejects(() => openDocumentAsync(subDir));

  // 拒绝旧版 OLE 二进制 Office 文件（即使改后缀为 .docx）
  const fakeOle = path.join(dir, "legacy.docx");
  fs.writeFileSync(fakeOle, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]));
  await assert.rejects(() => openDocumentAsync(fakeOle), err => err.code === "LEGACY_OLE_UNSUPPORTED");

  // 相对图片仅允许文档目录内受支持图片，拒绝穿越和符号链接
  const doc = await openDocumentAsync(file);
  const okImg = await doc.readRelativeImageAsync("./imgs/ok.png");
  assert.equal(okImg.ok, true);
  assert.equal(okImg.mime, "image/png");
  assert.equal((await doc.readRelativeImageAsync("../secret.png")).ok, false);
  assert.equal((await doc.readRelativeImageAsync("https://example.com/a.png")).ok, false);
  assert.equal((await doc.readRelativeImageAsync(outside)).ok, false);
  if (process.platform !== "win32") {
    const linkImg = path.join(dir, "imgs", "link.png");
    fs.symlinkSync(path.join(dir, "imgs", "ok.png"), linkImg);
    assert.equal((await doc.readRelativeImageAsync("./imgs/link.png")).ok, false);
  }
});

test("D02: 无变更保存不修改 mtime；只读/硬链接检测；独占副本写入绝不覆盖已有文件", async t => {
  const dir = mkTempDir(t);
  const file = path.join(dir, "memo.txt");
  fs.writeFileSync(file, "hello\r\n");
  const oldMtime = new Date(Date.now() - 60_000);
  fs.utimesSync(file, oldMtime, oldMtime);
  const beforeMtime = fs.statSync(file).mtimeMs;

  const doc = await openDocumentAsync(file);
  const noOp = await doc.saveAsync("hello\r\n");
  assert.equal(noOp.status, "saved");
  assert.equal(fs.statSync(file).mtimeMs, beforeMtime);

  // 独占副本写保护
  const target = path.join(dir, "existing.txt");
  fs.writeFileSync(target, "keep-me");
  await assert.rejects(() => writeExclusiveCopyAsync(target, "overwrite"), err => err.code === "TARGET_EXISTS");
  assert.equal(fs.readFileSync(target, "utf8"), "keep-me");

  const freshTarget = path.join(dir, "fresh.txt");
  assert.equal(await writeExclusiveCopyAsync(freshTarget, "new-copy"), true);
  assert.equal(fs.readFileSync(freshTarget, "utf8"), "new-copy");

  // 硬链接文件标记只读且拒绝原地覆写
  const linked = path.join(dir, "hardlink.txt");
  fs.linkSync(file, linked);
  const linkedDoc = await openDocumentAsync(linked);
  assert.equal(linkedDoc.metadata().readOnly, true);
  assert.equal(linkedDoc.metadata().readOnlyReason, "hardlink");
  assert.equal((await linkedDoc.saveAsync("try")).status, "readonly");
  assert.equal(fs.readFileSync(file, "utf8"), "hello\r\n");
});

test("D03: 崩溃恢复原子存储、权限、版本比较、Office 增量补丁与过期清理不触碰原件", async t => {
  const root = mkTempDir(t);
  const userFile = path.join(root, "report.md");
  fs.writeFileSync(userFile, "原始正文");
  const recoveryDir = path.join(root, "recovery");
  const store = createRecoveryStore({ rootDir: recoveryDir, getRetentionDays: () => 7 });

  const key = makeDocumentKey(userFile);
  const hash = sha256Hex(Buffer.from("原始正文"));
  const saved = await store.saveDraft({
    documentKey: key,
    fileName: "report.md",
    kind: "md",
    revision: 4,
    encoding: "utf-8",
    hadBom: false,
    lineEnding: "LF",
    sourceIdentity: { dev: 1, ino: 2, size: 12, mtimeMs: 1000, baselineHash: hash },
    content: "崩溃前的未保存稿件",
  });
  assert.equal(saved.ok, true);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(recoveryDir).mode & 0o777, 0o700);
    const files = fs.readdirSync(recoveryDir);
    assert.equal(files.length, 1);
    assert.equal(fs.statSync(path.join(recoveryDir, files[0])).mode & 0o777, 0o600);
  }

  // 保存旧版本 revision=3 时不能删掉 revision=4 的更新恢复草稿
  assert.equal(await store.removeDraft(key, { maxRevision: 3 }), false);
  const loaded = await store.getDraft(key);
  assert.equal(loaded.content, "崩溃前的未保存稿件");

  // 保存 revision=4 成功后才清除
  assert.equal(await store.removeDraft(key, { maxRevision: 4 }), true);
  assert.equal(await store.getDraft(key), null);

  // Office 仅存最小增量补丁而不复制大文件
  const officeKey = makeDocumentKey(path.join(root, "deck.pptx"));
  const patchRes = await store.saveDraft({
    documentKey: officeKey,
    fileName: "deck.pptx",
    kind: "pptx",
    revision: 2,
    sourceIdentity: { dev: 1, ino: 3, size: 5000000, mtimeMs: 2000, baselineHash: "abc" },
    officePatches: [{ target: "slide:0:run:1", text: "修改后的标题" }],
  });
  assert.equal(patchRes.ok, true);
  const summaries = await store.listDraftSummaries();
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].fileName, "deck.pptx");
  assert.equal("content" in summaries[0], false);

  // 过期清理不删除用户原件
  const old = Date.now() - 10 * 24 * 60 * 60 * 1000;
  await store.saveDraft({
    documentKey: key,
    fileName: "report.md",
    kind: "md",
    revision: 1,
    sourceIdentity: { dev: 1, ino: 2, size: 12, mtimeMs: 1000, baselineHash: hash },
    content: "过期草稿",
    updatedAt: old,
  });
  const pruned = await store.pruneExpired({ retentionDays: 7 });
  assert.equal(pruned.removedCount, 1);
  assert.equal(fs.readFileSync(userFile, "utf8"), "原始正文");
});

test("D07: 本机阅读偏好与位置独立于同步，不保存绝对路径且清理不删原件", t => {
  const root = mkTempDir(t);
  const store = createDocumentPreferencesStore({ getUserDataRoot: () => root });
  const defaults = store.readPreferences();
  assert.equal(defaults.recentFilesEnabled, false);
  assert.equal(defaults.crashRecoveryEnabled, true);
  assert.equal(defaults.defaultZoom, 100);

  const key = makeDocumentKey("/Users/secret/path/note.pdf");
  store.savePosition(key, { page: 5, scrollTop: 320, zoom: 125 });
  assert.equal(store.readPosition(key).page, 5);
  assert.equal(store.countReadingPositions(), 1);

  // 关闭最近文件时不记录；开启后也绝不落盘绝对路径
  assert.equal(store.recordRecentFile({ documentKey: key, fileName: "note.pdf", kind: "pdf" }), false);
  store.updatePreferences({ recentFilesEnabled: true, defaultZoom: 125, defaultMarkdownMode: "split" });
  assert.equal(store.recordRecentFile({ documentKey: key, fileName: "note.pdf", kind: "pdf" }), true);
  const recentRaw = fs.readFileSync(path.join(root, "document-recent-files.json"), "utf8");
  assert.ok(!recentRaw.includes("/Users/secret/path"));
  assert.equal(store.listRecentFiles().length, 1);

  store.clearReadingPositions();
  store.clearRecentFiles();
  assert.equal(store.countReadingPositions(), 0);
  assert.equal(store.listRecentFiles().length, 0);

  const assoc = getFileAssociationSummary({ platform: "darwin", isPortable: false, isWindowsStore: false });
  assert.equal(assoc.defaultHandlerStatus, "check-in-system-settings");
  assert.equal(assoc.formats.length, 7);
});
