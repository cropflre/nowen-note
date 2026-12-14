const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const profile = path.resolve(process.env.NOWEN_TASK_WIDGET_TEST_PROFILE || "");
if (path.dirname(profile) !== path.resolve(os.tmpdir()) || !path.basename(profile).startsWith("nowen-desktop-tasks-")) {
  throw new Error("桌面待办测试需要独立的临时数据目录");
}

const portFile = path.join(profile, "backend-port");
if (process.env.ELECTRON_RUN_AS_NODE === "1") {
  const { Server } = require("node:net");
  const listen = Server.prototype.listen;
  const working = path.join(profile, "backend");
  fs.mkdirSync(working, { recursive: true });
  process.chdir(working);
  // 使用实际后端，只在测试中将监听地址限制在本机。
  Server.prototype.listen = function (port, _hostname, ...rest) {
    this.once("listening", () => fs.writeFileSync(portFile, String(this.address().port), "utf8"));
    return Reflect.apply(listen, this, [port, "127.0.0.1", ...rest]);
  };
} else {
  const { app, session } = require("electron");
  const userData = path.join(profile, "profile");
  const data = path.join(userData, "nowen-data");
  fs.mkdirSync(data, { recursive: true });
  app.setPath("userData", userData);
  app.setPath("sessionData", userData);
  fs.writeFileSync(path.join(data, "settings.json"), JSON.stringify({ mode: "full" }), "utf8");
  process.env.NODE_OPTIONS = `--require=${JSON.stringify(__filename)}`;
  process.env.DISABLE_MDNS = "1";
  process.env.BACKUP_AUTO_ENABLED = "false";
  process.env.CALENDAR_EXPORT_TIMER_DISABLED = "1";
  process.env.BACKUP_DIR = path.join(profile, "backups");
  require("../../../electron/clipper-host.js").ensureNativeHostRegistered = () => ({ installed: [], failed: [] });

  const dbPath = path.join(data, "nowen-note.db");
  globalThis.readWidgetTestRows = () => {
    const db = require("../../../backend/node_modules/better-sqlite3")(dbPath, { readonly: true });
    try {
      return db.prepare("SELECT title, isCompleted, workspaceId FROM tasks").all();
    } finally {
      db.close();
    }
  };
  app.whenReady().then(() => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (request, callback) => {
      const url = new URL(request.url);
      const port = fs.existsSync(portFile) ? fs.readFileSync(portFile, "utf8") : "";
      const rejectCreate = globalThis.rejectWidgetTestCreate && request.method === "POST" && url.pathname === "/api/tasks";
      callback({ cancel: url.origin !== `http://127.0.0.1:${port}` || !!rejectCreate });
    });
  });
  require("../../../electron/main-bootstrap.js");
}
