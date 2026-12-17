import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("DCC-008: fnOS refuses missing retained storage and invalid secrets without initializing another database", { skip: process.platform === "win32" }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fnos-retained-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pkgVar = path.join(root, "var");
  const data = path.join(root, "old volume", "data");
  const config = path.join(pkgVar, "data-dir.conf");
  const errorLog = path.join(root, "error");
  fs.mkdirSync(pkgVar);
  fs.mkdirSync(path.join(root, "bin"));
  fs.symlinkSync(process.execPath, path.join(root, "bin/node"));
  fs.writeFileSync(config, data + "\n");
  const start = () => spawnSync("bash", [path.resolve(__dirname, "../../scripts/fpk-native/template/cmd/main"), "start"], {
    env: { PATH: process.env.PATH, TRIM_APPNAME: "nowen-note", TRIM_APPDEST: root, TRIM_PKGVAR: pkgVar, TRIM_TEMP_LOGFILE: errorLog },
  });

  assert.equal(start().status, 1);
  assert.equal(fs.existsSync(data), false);
  assert.equal(fs.existsSync(path.join(pkgVar, "data")), false);
  assert.equal(fs.readFileSync(config, "utf8"), data + "\n");
  assert.match(fs.readFileSync(errorLog, "utf8"), /数据目录/);

  fs.mkdirSync(data, { recursive: true });
  const secret = path.join(data, ".jwt_secret");
  fs.writeFileSync(secret, "short");
  assert.equal(start().status, 1);
  assert.equal(fs.readFileSync(secret, "utf8"), "short");
  assert.match(fs.readFileSync(errorLog, "utf8"), /密钥/);
  assert.equal(fs.existsSync(path.join(data, "nowen-note.db")), false);
});
