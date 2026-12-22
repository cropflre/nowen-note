import archiver from "archiver";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import Database from "better-sqlite3";

export interface BackupDirectoryStats {
  count: number;
  bytes: number;
}

export interface FullBackupFileStats {
  attachments: BackupDirectoryStats;
  fonts: BackupDirectoryStats;
  plugins: BackupDirectoryStats;
  pluginData: BackupDirectoryStats;
}

/**
 * Plugin directories that backups made before v1.6.7 do not contain. A restore replaces one only when the archive has it,
 * so restoring an old backup never deletes the plugin packages and plugin data that are on disk.
 */
export function pluginDirectoriesInArchive(entryPaths: string[]): Array<{ archiveDir: string; stagedName: string; destination: string[] }> {
  return [
    { archiveDir: "plugins/versions", stagedName: "plugins-versions", destination: ["plugins", "versions"] },
    { archiveDir: "plugins-data", stagedName: "plugins-data", destination: ["plugins-data"] },
  ].filter(({ archiveDir }) => entryPaths.some((entry) => entry.startsWith(`${archiveDir}/`)));
}

/**
 * Studio source trees are exported explicitly, never through an ordinary app backup.
 * The SQLite snapshot still needs its Studio inventory removed so restore cannot create
 * dangling projects whose files were intentionally excluded from the archive.
 */
export function scrubPluginStudioProjectsFromBackup(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    const tables = new Set((db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'plugin_studio_%'",
    ).all() as Array<{ name: string }>).map((row) => row.name));
    const transaction = db.transaction(() => {
      if (tables.has("plugin_studio_artifacts")) db.prepare("DELETE FROM plugin_studio_artifacts").run();
      if (tables.has("plugin_studio_generations")) db.prepare("DELETE FROM plugin_studio_generations").run();
      if (tables.has("plugin_studio_projects")) db.prepare("DELETE FROM plugin_studio_projects").run();
    });
    transaction();
    if (tables.size > 0) db.exec("VACUUM");
  } finally {
    db.close();
  }
}

interface FullBackupArchiveOptions {
  zipPath: string;
  dbPath: string;
  dataDir: string;
  buildMeta: (files: FullBackupFileStats, hasSecret: boolean) => unknown;
}

export function createBackupFilename(
  type: "full" | "db-only",
  id: string,
  now = new Date(),
): string {
  const timestamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const ext = type === "full" ? ".zip" : ".bak";
  return `nowen-backup-${type}-${timestamp}-${id.slice(0, 8)}${ext}`;
}

function addDirectory(
  archive: archiver.Archiver,
  srcDir: string,
  archiveDir: string,
): BackupDirectoryStats {
  let count = 0;
  let bytes = 0;

  const walk = (currentDir: string, relativeDir: string): void => {
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const absolutePath = path.join(currentDir, entry.name);
      const relativePath = path.posix.join(relativeDir, entry.name);
      if (entry.isDirectory()) {
        walk(absolutePath, relativePath);
      } else if (entry.isFile()) {
        archive.file(absolutePath, { name: path.posix.join(archiveDir, relativePath) });
        count += 1;
        bytes += fs.statSync(absolutePath).size;
      }
    }
  };

  if (fs.existsSync(srcDir)) walk(srcDir, "");
  if (count === 0) archive.append("", { name: `${archiveDir}/.keep` });
  return { count, bytes };
}

function isSqliteFile(file: string): boolean {
  const fd = fs.openSync(file, "r");
  try {
    const header = Buffer.alloc(16);
    return fs.readSync(fd, header, 0, 16, 0) === 16 && header.toString("latin1") === "SQLite format 3\0";
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Copies plugins-data to `target` first instead of archiving it live: running plugins keep writing there, a database copied
 * without its WAL loses recent rows, and a file that vanishes while the ZIP is written would fail the whole backup.
 */
async function snapshotPluginData(source: string, target: string): Promise<void> {
  fs.mkdirSync(target, { recursive: true });
  if (!fs.existsSync(source)) return;
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    try {
      if (entry.isDirectory()) {
        await snapshotPluginData(from, to);
      } else if (entry.isFile()) {
        const main = /^(.+)-(?:wal|shm|journal)$/.exec(from)?.[1];
        if (main && fs.existsSync(main) && isSqliteFile(main)) continue; // Its content is in the snapshot of the database.
        if (!isSqliteFile(from)) { await fs.promises.copyFile(from, to); continue; }
        const db = new Database(from, { fileMustExist: true });
        try { await db.backup(to, { progress: () => 0x7fffffff }); }
        finally { db.close(); }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

/**
 * 通过文件流生成完整备份，内存占用不随附件总大小线性增长。
 * 压缩等级使用 1，优先降低 NAS 的 CPU 峰值；图片、视频等附件继续保持 ZIP 兼容格式。
 */
export async function createFullBackupArchive(options: FullBackupArchiveOptions): Promise<FullBackupFileStats> {
  const pluginData = `${options.zipPath}.plugins-data`;
  try {
    await snapshotPluginData(path.join(options.dataDir, "plugins-data"), pluginData);
    return await writeFullBackupArchive(options, pluginData);
  } finally {
    fs.rmSync(pluginData, { recursive: true, force: true });
  }
}

async function writeFullBackupArchive(options: FullBackupArchiveOptions, pluginData: string): Promise<FullBackupFileStats> {
  const archive = archiver("zip", { zlib: { level: 1 } });

  archive.file(options.dbPath, { name: "db.sqlite" });
  // 只备份正式安装包和插件自己的数据；runtime、staging、quarantine、plugins-dev 和 plugin-projects
  // 都是临时/未信任状态。Studio 项目必须走显式项目导出。
  const installed = addDirectory(archive, path.join(options.dataDir, "plugins", "installed"), "plugins/installed");
  const versions = addDirectory(archive, path.join(options.dataDir, "plugins", "versions"), "plugins/versions");
  const files: FullBackupFileStats = {
    attachments: addDirectory(archive, path.join(options.dataDir, "attachments"), "attachments"),
    fonts: addDirectory(archive, path.join(options.dataDir, "fonts"), "fonts"),
    plugins: { count: installed.count + versions.count, bytes: installed.bytes + versions.bytes },
    pluginData: addDirectory(archive, pluginData, "plugins-data"),
  };

  const secretPath = path.join(options.dataDir, ".jwt_secret");
  let hasSecret = false;
  try {
    fs.accessSync(secretPath, fs.constants.R_OK);
    archive.file(secretPath, { name: ".jwt_secret" });
    hasSecret = true;
  } catch {
    // 密钥不存在或不可读时保持旧行为：跳过该文件，并在 meta.json 中明确标记。
  }
  const pluginSecretKeyPath = path.join(options.dataDir, ".plugin_secret_key");
  try {
    fs.accessSync(pluginSecretKeyPath, fs.constants.R_OK);
    archive.file(pluginSecretKeyPath, { name: ".plugin_secret_key" });
  } catch {
    // 尚未配置任何插件连接时该密钥可能不存在。
  }
  archive.append(JSON.stringify(options.buildMeta(files, hasSecret), null, 2), { name: "meta.json" });

  const output = fs.createWriteStream(options.zipPath, { flags: "wx" });
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      if (error) {
        archive.abort();
        output.destroy();
        reject(error);
      } else {
        resolve();
      }
    };

    output.once("close", () => finish());
    output.once("error", finish);
    archive.once("error", finish);
    archive.once("warning", finish);
    archive.pipe(output);
    archive.finalize().catch(finish);
  });

  return files;
}

/** 使用流式读取计算校验值，避免为大备份再分配一个等体积 Buffer。 */
export async function hashFileSha256(filePath: string): Promise<{ checksum: string; size: number }> {
  const hash = crypto.createHash("sha256");
  let size = 0;
  for await (const chunk of fs.createReadStream(filePath)) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    hash.update(buffer);
    size += buffer.length;
  }
  return { checksum: hash.digest("hex"), size };
}
