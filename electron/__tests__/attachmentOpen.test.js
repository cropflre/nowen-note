const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { cleanupAttachmentCopies, openAttachmentWithApp, openLocalAttachmentWithSystem } = require("../attachment-open");

const ATTACHMENT_ID = "123e4567-e89b-42d3-a456-426614174000";

const serverUrl = "https://notes.test/proxy";
const payload = {
  apiBase: serverUrl + "/public/api",
  attachmentId: ATTACHMENT_ID,
  kind: "attachments",
  signature: { sig: "test", exp: "123", scope: "user" },
};

function download(filename) {
  return new Response("original", {
    headers: { "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(filename) },
  });
}

test("打开方式只交付有下载权限的原件副本，保留中文文件名，退出时清理", async (t) => {
  t.after(cleanupAttachmentCopies);
  let opened;
  const result = await openAttachmentWithApp({
    serverUrl, payload,
    fetchFile: async (url, options) => {
      assert.equal(url, payload.apiBase + "/attachments/" + ATTACHMENT_ID + "?exp=123&sig=test&scope=user&download=1&proxy=1");
      assert.equal(options.redirect, "error");
      return download("带 空格 & 报告.xlsx");
    },
    choose: async file => { opened = file; return true; },
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(path.basename(opened), "带 空格 & 报告.xlsx");
  assert.equal(fs.readFileSync(opened, "utf8"), "original");
  cleanupAttachmentCopies();
  assert.equal(fs.existsSync(opened), false);
});

test("打开方式拒绝其他服务、非法路径、缺少签名、下载被拒及登录页面", async () => {
  let requests = 0;
  let choices = 0;
  const choose = async () => { choices++; return true; };
  const fetchFile = async () => { requests++; return download("test.txt"); };
  for (const invalid of [
    { apiBase: "https://other.test/proxy/api" }, { attachmentId: "../other" },
    { kind: "../settings" }, { signature: undefined },
  ]) {
    const result = await openAttachmentWithApp({ serverUrl, payload: { ...payload, ...invalid }, fetchFile, choose });
    assert.equal(result.ok, false);
  }
  assert.equal(requests, 0);
  for (const status of [200, 401, 403, 404]) {
    const result = await openAttachmentWithApp({
      serverUrl, payload, fetchFile: async () => new Response("error", { status }), choose,
    });
    assert.equal(result.error, "DOWNLOAD_FAILED");
  }
  assert.equal(choices, 0);
});

test("DCC-006: 下载期间切换账号时不弹出旧附件的应用选择器", async () => {
  const session = new AbortController();
  let choices = 0;
  const result = await openAttachmentWithApp({
    serverUrl, payload, signal: session.signal,
    fetchFile: async () => {
      session.abort();
      return download("private.pdf");
    },
    choose: async () => { choices++; return true; },
  });
  assert.equal(result.error, "CANCELLED");
  assert.equal(choices, 0);
});

test("任务和说说附件限制文件名，取消或启动失败时清除副本", async () => {
  for (const kind of ["task-attachments", "diary/attachments"]) {
    let opened;
    const result = await openAttachmentWithApp({
      serverUrl, payload: { ...payload, kind, signature: undefined },
      fetchFile: async url => {
        assert.equal(url, payload.apiBase + "/" + kind + "/" + ATTACHMENT_ID + "?download=1&proxy=1");
        return download("../outside.pdf");
      },
      choose: async file => {
        opened = file;
        if (kind === "task-attachments") throw new Error("启动失败");
        return false;
      },
    });
    assert.equal(result.error, kind === "task-attachments" ? "OPEN_FAILED" : "CANCELLED");
    assert.match(path.basename(path.dirname(opened)), /^nowen-open-/);
    assert.equal(fs.existsSync(opened), false);
  }
});

test("说说附件带上签名下载", async () => {
  const signature = { exp: "1", sig: "ab", scope: "v2.x" };
  const result = await openAttachmentWithApp({
    serverUrl, payload: { ...payload, kind: "diary/attachments", signature },
    fetchFile: async url => {
      assert.equal(url, payload.apiBase + "/diary/attachments/" + ATTACHMENT_ID + "?exp=1&sig=ab&scope=v2.x&download=1&proxy=1");
      return download("note.pdf");
    },
    choose: async () => false,
  });
  assert.equal(result.error, "CANCELLED");
});

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-attachment-open-"));
  const relativePath = path.join("2026", "08", "physical-name.xlsx");
  const filePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, "xlsx");
  return { root, relativePath, filePath };
}

test("使用后端返回的真实分月路径打开附件，不根据 attachmentId 猜文件名", async (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  let openedPath = "";

  const result = await openLocalAttachmentWithSystem({
    attachmentId: ATTACHMENT_ID,
    mode: "full",
    attachmentsRoot: fixture.root,
    loadMetadata: async () => ({ driver: "local", path: fixture.relativePath }),
    openPath: async (filePath) => {
      openedPath = filePath;
      return "";
    },
  });

  assert.deepEqual(result, { ok: true });
  assert.equal(openedPath, fs.realpathSync(fixture.filePath));
  assert.notEqual(path.basename(openedPath), `${ATTACHMENT_ID}.xlsx`);
});

test("拒绝非 UUID、Lite、S3、目录逃逸和不存在的文件", async (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  let openCount = 0;
  const openPath = async () => {
    openCount += 1;
    return "";
  };

  assert.equal((await openLocalAttachmentWithSystem({
    attachmentId: "../../outside",
    mode: "full",
    attachmentsRoot: fixture.root,
    loadMetadata: async () => ({ driver: "local", path: fixture.relativePath }),
    openPath,
  })).error, "INVALID_ATTACHMENT_ID");

  assert.equal((await openLocalAttachmentWithSystem({
    attachmentId: ATTACHMENT_ID,
    mode: "lite",
    attachmentsRoot: fixture.root,
    loadMetadata: async () => ({ driver: "local", path: fixture.relativePath }),
    openPath,
  })).error, "NOT_FULL_MODE");

  assert.equal((await openLocalAttachmentWithSystem({
    attachmentId: ATTACHMENT_ID,
    mode: "full",
    attachmentsRoot: fixture.root,
    loadMetadata: async () => ({ driver: "s3", path: fixture.relativePath }),
    openPath,
  })).error, "STORAGE_NOT_LOCAL");

  assert.equal((await openLocalAttachmentWithSystem({
    attachmentId: ATTACHMENT_ID,
    mode: "full",
    attachmentsRoot: fixture.root,
    loadMetadata: async () => ({ driver: "local", path: path.join("..", "outside.xlsx") }),
    openPath,
  })).error, "PATH_OUTSIDE_ATTACHMENTS_ROOT");

  assert.equal((await openLocalAttachmentWithSystem({
    attachmentId: ATTACHMENT_ID,
    mode: "full",
    attachmentsRoot: fixture.root,
    loadMetadata: async () => ({ driver: "local", path: path.join("missing", "file.xlsx") }),
    openPath,
  })).error, "ATTACHMENT_FILE_NOT_FOUND");

  assert.equal(openCount, 0);
});

test("shell.openPath 返回错误时透传明确失败", async (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));

  const result = await openLocalAttachmentWithSystem({
    attachmentId: ATTACHMENT_ID,
    mode: "full",
    attachmentsRoot: fixture.root,
    loadMetadata: async () => ({ driver: "local", path: fixture.relativePath }),
    openPath: async () => "No application is associated with the specified file",
  });

  assert.equal(result.ok, false);
  assert.equal(result.error, "OPEN_FAILED");
  assert.match(result.message, /No application/);
});
