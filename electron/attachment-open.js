const { nativeLabels } = require("./native-labels");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const { pipeline } = require("node:stream/promises");

const ATTACHMENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isPathInsideRoot(rootPath, candidatePath) {
  const relative = path.relative(rootPath, candidatePath);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

async function openLocalAttachmentWithSystem({
  attachmentId,
  mode,
  attachmentsRoot,
  loadMetadata,
  openPath,
}) {
  if (typeof attachmentId !== "string" || !ATTACHMENT_ID_PATTERN.test(attachmentId)) {
    return { ok: false, error: "INVALID_ATTACHMENT_ID" };
  }
  if (mode !== "full") return { ok: false, error: "NOT_FULL_MODE" };

  let metadata;
  try {
    metadata = await loadMetadata(attachmentId);
  } catch (error) {
    return { ok: false, error: "ATTACHMENT_METADATA_FAILED", message: error?.message || String(error) };
  }
  if (!metadata || metadata.ok === false) {
    return {
      ok: false,
      error: metadata?.error || "ATTACHMENT_NOT_FOUND",
      message: metadata?.message,
    };
  }
  if (metadata.driver !== "local") return { ok: false, error: "STORAGE_NOT_LOCAL" };
  if (typeof metadata.path !== "string" || !metadata.path.trim() || path.isAbsolute(metadata.path)) {
    return { ok: false, error: "INVALID_ATTACHMENT_PATH" };
  }

  const root = path.resolve(attachmentsRoot);
  const candidate = path.resolve(root, metadata.path);
  if (!isPathInsideRoot(root, candidate)) {
    return { ok: false, error: "PATH_OUTSIDE_ATTACHMENTS_ROOT" };
  }
  if (!fs.existsSync(candidate)) return { ok: false, error: "ATTACHMENT_FILE_NOT_FOUND" };

  let rootReal;
  let fileReal;
  try {
    rootReal = fs.realpathSync(root);
    fileReal = fs.realpathSync(candidate);
  } catch (error) {
    return { ok: false, error: "ATTACHMENT_FILE_NOT_FOUND", message: error?.message || String(error) };
  }
  if (!isPathInsideRoot(rootReal, fileReal)) {
    return { ok: false, error: "PATH_OUTSIDE_ATTACHMENTS_ROOT" };
  }
  try {
    if (!fs.statSync(fileReal).isFile()) return { ok: false, error: "ATTACHMENT_NOT_FILE" };
  } catch (error) {
    return { ok: false, error: "ATTACHMENT_FILE_NOT_FOUND", message: error?.message || String(error) };
  }

  try {
    const message = await openPath(fileReal);
    if (message) return { ok: false, error: "OPEN_FAILED", message };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: "OPEN_FAILED", message: error?.message || String(error) };
  }
}

const openCopies = new Set();

function cleanupAttachmentCopies() {
  for (const directory of openCopies) {
    try {
      fs.rmSync(directory, { recursive: true, force: true });
      openCopies.delete(directory);
    } catch { /* 外部程序可能仍锁定文件。 */ }
  }
}

// 只向当前桌面服务请求原件，签名中的下载权限由附件路由复核。
function attachmentDownloadUrl(serverUrl, { apiBase, kind, attachmentId, signature }) {
  if (typeof attachmentId !== "string" || !ATTACHMENT_ID_PATTERN.test(attachmentId)) return null;
  const server = new URL(serverUrl);
  const base = new URL(apiBase);
  const prefix = server.pathname.replace(/\/+$/, "").replace(/\/api$/, "");
  if (!["http:", "https:"].includes(server.protocol) || base.origin !== server.origin
    || !["/api", "/public/api", "/publicapi"].some(suffix => base.pathname === prefix + suffix)) return null;
  if (!["attachments", "task-attachments", "diary/attachments"].includes(kind)) return null;
  const url = new URL(server.origin);
  url.pathname = `${base.pathname}/${kind}/${attachmentId}`;
  // 笔记附件和说说附件凭签名下载；旧版服务端的说说附件没有签名。
  if (kind === "attachments" || (kind === "diary/attachments" && signature)) {
    for (const key of ["exp", "sig", "scope"]) {
      if (!signature?.[key]) return null;
      url.searchParams.set(key, signature[key]);
    }
  }
  url.searchParams.set("download", "1");
  // 打开本地副本只信任当前服务器，保持 redirect: "error"。
  url.searchParams.set("proxy", "1");
  return url.href;
}

async function chooseApplication(filePath, showDialog, locale, signal) {
  if (process.platform === "win32") {
    const chooser = path.join(process.env.SystemRoot, "System32", "OpenWith.exe");
    await promisify(execFile)(chooser, [filePath]);
    return true;
  }
  const mac = process.platform === "darwin";
  const copy = nativeLabels(locale);
  const { canceled, filePaths } = await showDialog({
    title: copy.chooserTitle,
    message: path.basename(filePath),
    buttonLabel: copy.open,
    properties: ["openFile"],
    defaultPath: mac ? "/Applications" : "/usr/bin",
    ...(mac && { filters: [{ name: copy.applications, extensions: ["app"] }] }),
  });
  if (canceled || !filePaths.length || signal?.aborted) return false;
  const application = filePaths[0];
  if (mac) {
    if (path.extname(application).toLowerCase() !== ".app") throw new Error("INVALID_APPLICATION");
    await promisify(execFile)("/usr/bin/open", ["-a", application, filePath]);
  } else {
    await fs.promises.access(application, fs.constants.X_OK);
    await new Promise((resolve, reject) => {
      const child = spawn(application, [filePath], { detached: true, stdio: "ignore" });
      child.once("error", reject);
      child.once("spawn", () => { child.unref(); resolve(); });
    });
  }
  return true;
}

async function openAttachmentWithApp({ serverUrl, payload, fetchFile, choose, signal }) {
  let directory;
  try {
    const url = attachmentDownloadUrl(serverUrl, payload);
    if (!url) return { ok: false, error: "INVALID_ATTACHMENT" };
    const response = await fetchFile(url, { redirect: "error", cache: "no-store", signal });
    const disposition = response.headers.get("content-disposition") || "";
    const encoded = disposition.match(/^attachment;\s*filename\*=UTF-8''([^;]+)/i)?.[1];
    if (response.status !== 200 || !response.body || !encoded) {
      await response.body?.cancel();
      return { ok: false, error: "DOWNLOAD_FAILED" };
    }
    const filename = decodeURIComponent(encoded).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/[. ]+$/, "");
    if (!filename) return { ok: false, error: "INVALID_FILENAME" };
    directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "nowen-open-"));
    const filePath = path.join(directory, filename);
    await pipeline(response.body, fs.createWriteStream(filePath, { flags: "wx", mode: 0o600 }));
    if (signal?.aborted || !await choose(filePath)) return { ok: false, error: "CANCELLED" };
    // 外部应用异步读取，成功时保留副本到桌面端退出。
    openCopies.add(directory);
    return { ok: true };
  } catch {
    return { ok: false, error: signal?.aborted ? "CANCELLED" : "OPEN_FAILED" };
  } finally {
    if (directory && !openCopies.has(directory)) {
      await fs.promises.rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }
}

module.exports = {
  chooseApplication,
  cleanupAttachmentCopies,
  openAttachmentWithApp,
  openLocalAttachmentWithSystem,
};
