"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const template = file => read("node_modules/app-builder-lib/templates/nsis/" + file);

test("DCC-008: Windows upgrade inspects the previous installation before electron-builder launches the old uninstaller", () => {
  const config = require("../../electron/builder.config.js");
  const include = read(config.nsis.include);
  assert.match(include, /!include "nowen-data-guard.nsh"/);
  const guard = read("build/nowen-data-guard.nsh");
  const setup = template("installer.nsi");
  const init = setup.indexOf("!insertmacro customInit");
  assert.ok(init > 0 && init < setup.indexOf('!include "installSection.nsh"'));
  assert.match(template("installSection.nsh"), /!insertmacro uninstallOldVersion SHELL_CONTEXT/);
  assert.match(guard, /!macro customInit[\s\S]*nowenCheckPrevious HKCU[\s\S]*nowenCheckPrevious HKLM/);
  assert.match(guard, /InstallLocation/);
  assert.match(guard, /UninstallString/);
  assert.match(guard, /!macro customUnInit[\s\S]*Call un.NowenCheckTree/);
  assert.match(template("uninstaller.nsh"), /!insertmacro customUnInit[\s\S]*RMDir \/r \$INSTDIR/);
  assert.doesNotMatch(guard, /^\s*(?:Delete|Rename|RMDir|CopyFiles)\b/im);
});

test("DCC-008: initial selection, data migration and offline cache protect the executable directory", () => {
  const source = read("electron/main.js");
  assert.match(source, /path\.dirname\(app\.getPath\("exe"\)\)/);
  assert.equal(source.match(/installDir: windowsInstallDir\(\)/g)?.length, 2);
  assert.match(source, /insideInstallDir\(targetPath, windowsInstallDir\(\)\)/);
});

test("DCC-008: compiled NSIS guard stops silently before touching nested Windows data", {
  skip: process.platform !== "win32" && !process.env.ELECTRON_BUILDER_NSIS_DIR,
}, async t => {
  const { spawnSync } = require("node:child_process");
  const { NsisTargetOptions, NSIS_PATH } = require("app-builder-lib/out/targets/nsis/nsisUtil");
  NsisTargetOptions.resolve({});
  const nsis = await NSIS_PATH();
  const work = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "nowen-nsis-"));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  fs.copyFileSync(path.join(root, "build/nowen-data-guard.nsh"), path.join(work, "guard.nsh"));
  fs.writeFileSync(path.join(work, "test.nsi"), String.raw`
    Unicode true
    RequestExecutionLevel user
    SilentInstall silent
    OutFile "probe.exe"
    !include "guard.nsh"
    Section
      Push "$EXEDIR\Nowen Note"
      Call NowenCheckTree
    SectionEnd
  `);
  const win = process.platform === "win32";
  const compiler = path.join(nsis, win ? "Bin" : process.platform === "darwin" ? "mac" : "linux", win ? "makensis.exe" : "makensis");
  const build = spawnSync(compiler, ["-V2", "-INPUTCHARSET", "UTF8", "test.nsi"], {
    cwd: work, encoding: "utf8", env: { ...process.env, NSISDIR: nsis },
  });
  assert.equal(build.status, 0, String(build.error || build.stderr || build.stdout));
  if (!win) return t.diagnostic("Cross-compiled only. Windows runs the executable.");
  const probe = expected => {
    const run = spawnSync(path.join(work, "probe.exe"), ["/S"], { cwd: work, timeout: 15000 });
    assert.equal(run.status, expected, String(run.error || run.status));
  };
  const install = path.join(work, "Nowen Note");
  fs.mkdirSync(path.join(install, "resources", "app"), { recursive: true });
  fs.writeFileSync(path.join(install, "resources", "app.asar"), "test");
  probe(0);
  for (const marker of ["data/nowen-note.db", "用户/旧库/.local_account_secret", "custom/attachments/image.png", "backups-pre-update/copy.db"]) {
    const file = path.join(install, marker);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "preserve");
    probe(42);
    assert.equal(fs.readFileSync(file, "utf8"), "preserve");
    fs.rmSync(path.join(install, marker.split("/")[0]), { recursive: true });
  }
  fs.symlinkSync(install, path.join(install, "junction"), "junction");
  probe(42);
});
