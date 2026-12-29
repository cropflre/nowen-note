const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app } = require("electron");

const profile = path.resolve(process.env.NOWEN_DOC_VIEWER_TEST_PROFILE || "");
if (path.dirname(profile) !== path.resolve(os.tmpdir()) || !path.basename(profile).startsWith("nowen-doc-viewer-e2e-")) {
  console.error("独立文档阅读器 E2E 需要独立的临时数据目录");
  process.exit(1);
}

const userData = path.join(profile, "profile");
fs.mkdirSync(userData, { recursive: true });
app.setPath("userData", userData);
app.setPath("sessionData", userData);

// 固定语言为简体中文以保证界面文本断言稳定；不创建 nowen-data / SQLite 库，验证零笔记库污染。
fs.writeFileSync(path.join(userData, "ui-language"), "zh-CN", "utf8");
process.env.DISABLE_MDNS = "1";
process.env.BACKUP_AUTO_ENABLED = "false";

require("../../../electron/clipper-host.js").ensureNativeHostRegistered = () => ({ installed: [], failed: [] });
require("../../../electron/main-bootstrap.js");
