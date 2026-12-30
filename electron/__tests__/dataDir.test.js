const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  FIRST_RUN_DATA_MARKERS,
  getDefaultDataPath,
  getDataDirPointerPath,
  getUserDataPathFromRoot,
  shouldPromptDataDirOnFirstRun,
  writeCustomDataDir,
  validateMigrationTarget,
  copyDataDir,
} = require("../dataDir");

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "nowen-data-dir-"));
}

test("uses the default nowen-data directory when no pointer exists", () => {
  const root = tempRoot();

  assert.equal(getUserDataPathFromRoot(root), path.join(root, "nowen-data"));
});

test("reads a valid custom data directory from the bootstrap pointer", () => {
  const root = tempRoot();
  const custom = path.join(root, "custom data");
  fs.mkdirSync(custom, { recursive: true });

  writeCustomDataDir(root, custom);

  assert.equal(getDataDirPointerPath(root), path.join(root, "nowen-data-location.json"));
  assert.equal(getUserDataPathFromRoot(root), custom);
});

test("refuses a custom data directory under Program Files without opening a different library", () => {
  const root = tempRoot();
  const programFiles = path.join(root, "Program Files");
  const custom = path.join(programFiles, "Nowen Note");
  fs.mkdirSync(custom, { recursive: true });
  writeCustomDataDir(root, custom);

  const originalProgramFiles = process.env.ProgramFiles;
  process.env.ProgramFiles = programFiles;
  try {
    assert.throws(() => getUserDataPathFromRoot(root), { code: "DATA_DIR_INVALID" });
  } finally {
    if (originalProgramFiles === undefined) delete process.env.ProgramFiles;
    else process.env.ProgramFiles = originalProgramFiles;
  }
});

test("rejects unsafe migration targets", () => {
  const root = tempRoot();
  const currentDir = getDefaultDataPath(root);
  const childDir = path.join(currentDir, "nested");
  const nonEmptyDir = path.join(root, "non-empty");
  const rootDir = path.parse(root).root;
  fs.mkdirSync(nonEmptyDir, { recursive: true });
  fs.writeFileSync(path.join(nonEmptyDir, "other.txt"), "x", "utf8");

  assert.equal(validateMigrationTarget("relative-dir", { currentDir }).ok, false);
  assert.equal(validateMigrationTarget(childDir, { currentDir }).ok, false);
  assert.equal(validateMigrationTarget(rootDir, { currentDir }).ok, false);
  assert.equal(validateMigrationTarget(nonEmptyDir, { currentDir }).ok, false);

  const originalProgramFiles = process.env.ProgramFiles;
  process.env.ProgramFiles = path.join(root, "Program Files");
  try {
    const programFilesTarget = path.join(process.env.ProgramFiles, "Nowen Note");
    assert.equal(validateMigrationTarget(programFilesTarget, { currentDir }).ok, false);
  } finally {
    if (originalProgramFiles === undefined) delete process.env.ProgramFiles;
    else process.env.ProgramFiles = originalProgramFiles;
  }
});

test("prompts for data directory on full first run without existing data", () => {
  const root = tempRoot();

  assert.equal(shouldPromptDataDirOnFirstRun(root, { mode: "full", liteOnly: false }), true);
});

test("does not prompt when a custom pointer already exists", () => {
  const root = tempRoot();
  const custom = path.join(root, "custom data");
  fs.mkdirSync(custom, { recursive: true });
  writeCustomDataDir(root, custom);

  assert.equal(shouldPromptDataDirOnFirstRun(root, { mode: "full", liteOnly: false }), false);
});

test("does not prompt when default data directory contains existing user data", () => {
  for (const marker of FIRST_RUN_DATA_MARKERS) {
    const root = tempRoot();
    const defaultDir = getDefaultDataPath(root);
    fs.mkdirSync(defaultDir, { recursive: true });
    const markerPath = path.join(defaultDir, marker);
    if (marker === "attachments") {
      fs.mkdirSync(markerPath, { recursive: true });
    } else {
      fs.writeFileSync(markerPath, "x", "utf8");
    }

    assert.equal(shouldPromptDataDirOnFirstRun(root, { mode: "full", liteOnly: false }), false);
  }
});

test("does not prompt in lite mode or lite-only builds", () => {
  const root = tempRoot();

  assert.equal(shouldPromptDataDirOnFirstRun(root, { mode: "lite", liteOnly: false }), false);
  assert.equal(shouldPromptDataDirOnFirstRun(root, { mode: "full", liteOnly: true }), false);
});

test("DCC-006: startup never falls back to a blank library for an inaccessible configured data directory", () => {
  const root = tempRoot();
  const custom = path.join(root, "other drive", "library");
  writeCustomDataDir(root, custom);
  for (const dir of [root, path.dirname(custom)]) {
    fs.mkdirSync(dir, { recursive: true });
    assert.throws(() => getUserDataPathFromRoot(root), { code: "DATA_DIR_UNAVAILABLE" });
    assert.equal(fs.existsSync(getDefaultDataPath(root)), false);
  }
  fs.mkdirSync(custom);
  assert.equal(getUserDataPathFromRoot(root), custom);
  fs.writeFileSync(getDataDirPointerPath(root), "{");
  assert.throws(() => getUserDataPathFromRoot(root), { code: "DATA_DIR_INVALID" });
});

test("DCC-008: Windows setup must never own the database or attachments directory", (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const installDir = path.join(root, "ProgramData", "nowen", "Nowen Note");
  const resourcesPath = path.join(installDir, "resources");
  const options = { installDir, resourcesPath, appPath: path.join(resourcesPath, "app.asar"), currentDir: path.join(root, "profile") };
  fs.mkdirSync(resourcesPath, { recursive: true });
  const data = path.join(installDir, "data");
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, "nowen-note.db"), "old");
  const alias = path.join(root, "alias");
  fs.symlinkSync(installDir, alias, "junction");
  for (const dir of [installDir, data, path.join(alias, "custom", "nested"), path.join(installDir, "..my notes")]) {
    assert.deepEqual(validateMigrationTarget(dir, options), { ok: false, error: "TARGET_INSIDE_APP" });
  }
  assert.equal(validateMigrationTarget(installDir + " Data", options).ok, true);
  assert.equal(fs.readFileSync(path.join(data, "nowen-note.db"), "utf8"), "old");
});

test("DCC-008: migration cannot overwrite another library, first-run selection may reopen one", () => {
  const root = tempRoot();
  const dir = path.join(root, "other");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "nowen-note.db"), "other");
  const currentDir = path.join(root, "current");
  assert.equal(validateMigrationTarget(dir, { currentDir }).error, "TARGET_NOT_EMPTY");
  assert.equal(validateMigrationTarget(dir, { currentDir, allowExistingLibrary: true }).ok, true);
});

test("DCC-008: a file appearing after migration validation cannot be overwritten", (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const currentDir = path.join(root, "current");
  const other = path.join(root, "other");
  fs.mkdirSync(currentDir);
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(currentDir, "nowen-note.db"), "source");
  assert.equal(validateMigrationTarget(other, { currentDir }).ok, true);
  const existing = path.join(other, "nowen-note.db");
  fs.writeFileSync(existing, "other");
  assert.throws(() => copyDataDir(currentDir, other), { code: "ERR_FS_CP_EEXIST" });
  assert.equal(fs.readFileSync(existing, "utf8"), "other");
});
