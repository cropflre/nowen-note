import { getDb } from "../db/schema.js";
import { pluginManifestMain, pluginManifestPublisher, type PluginManifest, type PluginRegistryRecord, type PluginSource, type PluginStatus, type PluginTrustLevel, type PluginVersionRecord } from "./types.js";

function now(): string {
  return new Date().toISOString();
}

export class PluginRegistry {
  list(): PluginRegistryRecord[] {
    return getDb().prepare("SELECT * FROM plugin_registry ORDER BY name COLLATE NOCASE").all() as PluginRegistryRecord[];
  }

  get(id: string): PluginRegistryRecord | undefined {
    return getDb().prepare("SELECT * FROM plugin_registry WHERE id = ?").get(id) as PluginRegistryRecord | undefined;
  }

  upsert(input: {
    manifest: PluginManifest;
    source: PluginSource;
    trustLevel: PluginTrustLevel;
    status: PluginStatus;
    checksum: string;
    installedPath: string;
    installedBy: string | null;
    publisherKeyId?: string | null;
    signature?: string | null;
    signatureState?: string;
    artifactUrl?: string | null;
    nodeRuntimeConfirmedBy?: string | null;
  }): PluginRegistryRecord {
    const timestamp = now();
    const confirmedAt = input.nodeRuntimeConfirmedBy ? timestamp : null;
    const db = getDb();
    db.transaction(() => {
    db.prepare(`
      INSERT INTO plugin_registry (
        id, name, version, apiVersion, runtime, main, source, trustLevel, status,
        checksum, manifestJson, installedPath, installedBy, installedAt, updatedAt, lastError,
        publisher, signatureState, updatePolicy, lifecycleState, stateUpdatedAt,
        nodeRuntimeConfirmedAt, nodeRuntimeConfirmedBy
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'installed', ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        previousVersion=CASE WHEN plugin_registry.version<>excluded.version THEN plugin_registry.version ELSE plugin_registry.previousVersion END,
        nodeRuntimeConfirmedAt=CASE
          WHEN excluded.nodeRuntimeConfirmedAt IS NOT NULL THEN excluded.nodeRuntimeConfirmedAt
          WHEN plugin_registry.apiVersion=excluded.apiVersion
            AND plugin_registry.runtime=excluded.runtime
            AND COALESCE(plugin_registry.publisher,'')=COALESCE(excluded.publisher,'')
            AND plugin_registry.trustLevel=excluded.trustLevel
          THEN plugin_registry.nodeRuntimeConfirmedAt
          ELSE NULL
        END,
        nodeRuntimeConfirmedBy=CASE
          WHEN excluded.nodeRuntimeConfirmedBy IS NOT NULL THEN excluded.nodeRuntimeConfirmedBy
          WHEN plugin_registry.apiVersion=excluded.apiVersion
            AND plugin_registry.runtime=excluded.runtime
            AND COALESCE(plugin_registry.publisher,'')=COALESCE(excluded.publisher,'')
            AND plugin_registry.trustLevel=excluded.trustLevel
          THEN plugin_registry.nodeRuntimeConfirmedBy
          ELSE NULL
        END,
        name=excluded.name, version=excluded.version, apiVersion=excluded.apiVersion,
        runtime=excluded.runtime, main=excluded.main, source=excluded.source,
        trustLevel=excluded.trustLevel, status=excluded.status, checksum=excluded.checksum,
        manifestJson=excluded.manifestJson, installedPath=excluded.installedPath,
        installedBy=excluded.installedBy, updatedAt=excluded.updatedAt, lastError=NULL,
        publisher=excluded.publisher,signatureState=excluded.signatureState,
        lifecycleState='installed',activeOperationId=NULL,stateUpdatedAt=excluded.stateUpdatedAt
    `).run(
      input.manifest.id, input.manifest.name, input.manifest.version,
      input.manifest.apiVersion, input.manifest.runtime, pluginManifestMain(input.manifest),
      input.source, input.trustLevel, input.status, input.checksum,
      JSON.stringify(input.manifest), input.installedPath, input.installedBy,
      timestamp, timestamp, pluginManifestPublisher(input.manifest), input.signatureState || "unsigned",
      input.manifest.runtime === "sandbox-js" && input.trustLevel === "official" ? "automatic" : "manual",
      timestamp, confirmedAt, input.nodeRuntimeConfirmedBy || null,
    );
    getDb().prepare(`INSERT INTO plugin_versions
      (pluginId,version,manifestJson,checksum,installedPath,source,trustLevel,status,installedAt,verifiedAt,publisherKeyId,signature,signatureState,artifactUrl)
      VALUES (?,?,?,?,?,?,?,?,?,NULL,?,?,?,?)
      ON CONFLICT(pluginId,version) DO UPDATE SET
        manifestJson=excluded.manifestJson,checksum=excluded.checksum,installedPath=excluded.installedPath,
        source=excluded.source,trustLevel=excluded.trustLevel,status=excluded.status,
        publisherKeyId=excluded.publisherKeyId,signature=excluded.signature,signatureState=excluded.signatureState,artifactUrl=excluded.artifactUrl`)
      .run(input.manifest.id, input.manifest.version, JSON.stringify(input.manifest), input.checksum,
        input.installedPath, input.source, input.trustLevel, input.status, timestamp,
        input.publisherKeyId || null, input.signature || null, input.signatureState || "unsigned", input.artifactUrl || null);
    })();
    return this.get(input.manifest.id)!;
  }

  registerVersion(input: {
    manifest: PluginManifest;
    checksum: string;
    installedPath: string;
    source: PluginSource;
    trustLevel: PluginTrustLevel;
    status: string;
    publisherKeyId?: string | null;
    signature?: string | null;
    signatureState?: string;
    artifactUrl?: string | null;
  }): PluginVersionRecord {
    const existing = this.getVersion(input.manifest.id, input.manifest.version);
    if (existing && existing.checksum !== input.checksum) throw Object.assign(new Error("相同插件坐标对应不同内容"), { code: "PLUGIN_VERSION_COORDINATE_CONFLICT" });
    getDb().prepare(`INSERT INTO plugin_versions
      (pluginId,version,manifestJson,checksum,installedPath,source,trustLevel,status,installedAt,verifiedAt,publisherKeyId,signature,signatureState,artifactUrl)
      VALUES (?,?,?,?,?,?,?,?,?,NULL,?,?,?,?)
      ON CONFLICT(pluginId,version) DO UPDATE SET
        manifestJson=excluded.manifestJson,installedPath=excluded.installedPath,source=excluded.source,
        trustLevel=excluded.trustLevel,status=excluded.status,publisherKeyId=excluded.publisherKeyId,
        signature=excluded.signature,signatureState=excluded.signatureState,artifactUrl=excluded.artifactUrl`)
      .run(
        input.manifest.id, input.manifest.version, JSON.stringify(input.manifest), input.checksum,
        input.installedPath, input.source, input.trustLevel, input.status, now(),
        input.publisherKeyId || null, input.signature || null, input.signatureState || "unsigned", input.artifactUrl || null,
      );
    return this.getVersion(input.manifest.id, input.manifest.version)!;
  }

  recordForVersion(id: string, version: string, options: { nodeRuntimeConfirmedBy?: string | null } = {}): PluginRegistryRecord {
    const current = this.get(id);
    const target = this.getVersion(id, version);
    if (!current || !target) throw Object.assign(new Error("插件版本不存在"), { code: "PLUGIN_VERSION_NOT_FOUND" });
    const manifest = JSON.parse(target.manifestJson) as PluginManifest;
    const sameRuntimeBoundary = current.apiVersion === manifest.apiVersion
      && current.runtime === manifest.runtime
      && (current.apiVersion === 2 ? current.publisher : null) === pluginManifestPublisher(manifest)
      && current.trustLevel === target.trustLevel;
    return {
      ...current,
      name: manifest.name,
      version: target.version,
      apiVersion: manifest.apiVersion,
      runtime: manifest.runtime,
      main: pluginManifestMain(manifest),
      source: target.source,
      trustLevel: target.trustLevel,
      checksum: target.checksum,
      manifestJson: target.manifestJson,
      installedPath: target.installedPath,
      publisher: pluginManifestPublisher(manifest),
      signatureState: target.signatureState || "unsigned",
      nodeRuntimeConfirmedAt: options.nodeRuntimeConfirmedBy ? now() : sameRuntimeBoundary ? current.nodeRuntimeConfirmedAt : null,
      nodeRuntimeConfirmedBy: options.nodeRuntimeConfirmedBy || (sameRuntimeBoundary ? current.nodeRuntimeConfirmedBy : null),
    };
  }

  /** A development directory holds only its current content, so it keeps a single version row. */
  refreshDevelopmentManifest(manifest: PluginManifest, checksum: string): void {
    const db = getDb();
    const manifestJson = JSON.stringify(manifest);
    db.transaction(() => {
      db.prepare(`UPDATE plugin_registry SET name=?,version=?,apiVersion=?,runtime=?,main=?,checksum=?,manifestJson=?,publisher=?,previousVersion=NULL,updatedAt=?
        WHERE id=? AND source='dev'`)
        .run(manifest.name, manifest.version, manifest.apiVersion, manifest.runtime, pluginManifestMain(manifest), checksum, manifestJson, pluginManifestPublisher(manifest), now(), manifest.id);
      const [current, ...older] = this.listVersions(manifest.id);
      for (const version of older) db.prepare("DELETE FROM plugin_versions WHERE pluginId=? AND version=?").run(manifest.id, version.version);
      db.prepare("UPDATE plugin_versions SET version=?,manifestJson=?,checksum=? WHERE pluginId=? AND version=?")
        .run(manifest.version, manifestJson, checksum, manifest.id, current.version);
    })();
  }

  setStatus(id: string, status: PluginStatus, lastError: string | null = null): void {
    getDb().prepare("UPDATE plugin_registry SET status=?, lastError=?, updatedAt=? WHERE id=?").run(status, lastError, now(), id);
  }

  setPath(id: string, installedPath: string): void {
    const db = getDb();
    db.transaction(() => {
      db.prepare("UPDATE plugin_registry SET installedPath=?, updatedAt=? WHERE id=?").run(installedPath, now(), id);
      db.prepare("UPDATE plugin_versions SET installedPath=? WHERE pluginId=? AND version=(SELECT version FROM plugin_registry WHERE id=?)").run(installedPath, id, id);
    })();
  }

  listVersions(id: string): PluginVersionRecord[] {
    return getDb().prepare("SELECT * FROM plugin_versions WHERE pluginId=? ORDER BY installedAt DESC").all(id) as PluginVersionRecord[];
  }

  getVersion(id: string, version: string): PluginVersionRecord | undefined {
    return getDb().prepare("SELECT * FROM plugin_versions WHERE pluginId=? AND version=?").get(id, version) as PluginVersionRecord | undefined;
  }

  markCurrentVersion(id: string, status: string, verified: boolean): void {
    getDb().prepare(`UPDATE plugin_versions SET status=?,verifiedAt=? WHERE pluginId=? AND version=(SELECT version FROM plugin_registry WHERE id=?)`)
      .run(status, verified ? now() : null, id, id);
  }

  remove(id: string): void {
    getDb().prepare("DELETE FROM plugin_registry WHERE id = ?").run(id);
  }

  restoreRetainedStorage(id: string, publisher: string): void {
    const db = getDb();
    db.transaction(() => {
      if (db.prepare("SELECT 1 FROM plugin_storage WHERE pluginId=? LIMIT 1").get(id)) return;
      db.prepare(`INSERT OR IGNORE INTO plugin_storage(pluginId,scopeType,scopeId,key,value,updatedAt)
        SELECT pluginId,scopeType,scopeId,key,value,updatedAt FROM plugin_retained_storage WHERE pluginId=? AND publisher=?`).run(id, publisher);
      db.prepare("DELETE FROM plugin_retained_storage WHERE pluginId=? AND publisher=?").run(id, publisher);
    })();
  }
}
