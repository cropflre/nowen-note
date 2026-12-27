import crypto from "node:crypto";
import { getDb } from "../db/schema.js";
import { checkExtensionImage, EXTENSION_IMAGE_LIMITS, extensionImageError, type ExtensionImage } from "./extensionImages.js";
import { nowenVersionSatisfies } from "./manifest.js";
import {
  OFFICIAL_REGISTRY_TRUST_ROOTS,
  officialTrustRootsFor,
  RESERVED_OFFICIAL_REGISTRY_SOURCE_IDS,
} from "./officialRegistryTrustRoots.js";
import { PACKAGE_LIMITS } from "./packageValidator.js";
import { RegistryMetadataGuard, type GuardedRegistryDocument } from "./registryMetadataGuard.js";
import { RegistryTrust, type RegistryRootRotation } from "./registryTrust.js";
import { secureRegistryFetch } from "./secureRegistryFetch.js";
import { SecurityAdvisoryService, type SecurityAdvisory } from "./securityAdvisoryService.js";
import { isEd25519PublicKey, verifyArtifactSignature } from "./signatures.js";
import type { PluginTrustLevel } from "./types.js";

export interface EcosystemSource { id: string; name: string; indexUrl: string; official: boolean; enabled: boolean; registryKeyId: string | null; registryPublicKey: string | null }
export interface EcosystemVersion { version: string; apiVersion: 2 | 4; runtime: "sandbox-js" | "node-action" | "declarative" | "unrestricted"; artifactUrl: string; sha256: string; publisherKeyId: string; signature: string; nowen: string; permissions: string[]; permissionConfig?: { externalFetchHosts?: string[] }; platforms?: string[]; runtimePlatform?: string[]; uiPlatform?: string[]; channel?: string; publishedAt?: string; changelog?: string }
/** A picture listed in the signed index: `url` is below the index directory and `sha256` pins its bytes. */
export interface EcosystemImage { url: string; sha256: string }
export interface EcosystemExtension { id: string; publisher: string; name: string; description?: string; trustLevel?: PluginTrustLevel; icon?: EcosystemImage; screenshots?: EcosystemImage[]; versions: EcosystemVersion[] }
export interface EcosystemIndex extends GuardedRegistryDocument {
  protocolVersion: 2;
  rootRotations?: RegistryRootRotation[];
  publishers: Array<{ publisher: string; extensionId?: string; keyId: string; publicKey: string; state: "active" | "revoked"; validFrom?: string; validUntil?: string }>;
  extensions: EcosystemExtension[];
  advisories?: SecurityAdvisory[];
}

function sha256(bytes: Buffer): string { return crypto.createHash("sha256").update(bytes).digest("hex"); }

function fetchSignedRegistry(url: string, maxBytes: number): Promise<Buffer> {
  return secureRegistryFetch(url, maxBytes, { allowTransparentProxyDns: true });
}

/** Byte transport for signed indexes and artifacts. Everything it returns is still signature-, digest- and policy-checked. */
export type RegistryTransport = (url: string, maxBytes: number) => Promise<Buffer>;

/** Runtime platform used for Registry compatibility checks (matches what download() enforces). */
export function currentPluginRuntimePlatform(): "server" | "desktop-full" {
  return process.env.ELECTRON_USER_DATA ? "desktop-full" : "server";
}

export class EcosystemRegistry {
  readonly advisories = new SecurityAdvisoryService();
  private readonly trust = new RegistryTrust();
  private readonly metadataGuard = new RegistryMetadataGuard();
  /** In-process test harnesses may replace the network transport; production always uses the pinned HTTPS fetch. */
  transport: RegistryTransport = fetchSignedRegistry;
  /** Recently shown catalogue pictures by digest, so scrolling does not download them again. */
  private readonly images = new Map<string, ExtensionImage>();

  listSources(): EcosystemSource[] {
    const official = new Map<string, EcosystemSource>();
    for (const root of OFFICIAL_REGISTRY_TRUST_ROOTS) {
      if (!official.has(root.sourceId)) official.set(root.sourceId, {
        id: root.sourceId,
        name: root.sourceName,
        indexUrl: root.indexUrl,
        official: true,
        enabled: true,
        registryKeyId: null,
        registryPublicKey: null,
      });
    }
    const custom = (getDb().prepare("SELECT * FROM plugin_sources ORDER BY name").all() as any[])
      .filter((row) => !Boolean(row.official) && !RESERVED_OFFICIAL_REGISTRY_SOURCE_IDS.has(row.id))
      .map((row) => ({ ...row, official: false, enabled: Boolean(row.enabled) } as EcosystemSource));
    return [...official.values(), ...custom];
  }

  upsertSource(source: Omit<EcosystemSource, "enabled" | "official"> & { enabled?: boolean; official?: boolean }): EcosystemSource[] {
    if (source.official || RESERVED_OFFICIAL_REGISTRY_SOURCE_IDS.has(source.id)) {
      throw Object.assign(new Error("Official Registry 配置与公钥只能随客户端编译发布"), { code: "OFFICIAL_REGISTRY_OVERRIDE_DENIED" });
    }
    if (!/^https:\/\//.test(source.indexUrl) || !source.registryKeyId || !source.registryPublicKey || !isEd25519PublicKey(source.registryPublicKey)) {
      throw Object.assign(new Error("Custom Registry 必须配置 HTTPS 与管理员 pinned Ed25519 公钥"), { code: "CUSTOM_REGISTRY_PIN_REQUIRED" });
    }
    const at = new Date().toISOString();
    const db = getDb();
    const existing = db.prepare("SELECT registryKeyId,registryPublicKey,official FROM plugin_sources WHERE id=?").get(source.id) as {
      registryKeyId: string | null; registryPublicKey: string | null; official: number;
    } | undefined;
    if (existing?.official) throw Object.assign(new Error("Official Registry 配置不可由 API 修改"), { code: "OFFICIAL_REGISTRY_OVERRIDE_DENIED" });
    db.transaction(() => {
      if (existing && (existing.registryKeyId !== source.registryKeyId || existing.registryPublicKey !== source.registryPublicKey)) {
        // 管理员显式重新 pin 时丢弃旧信任链和旧签名缓存，避免跨根继承信任。
        this.advisories.resetSource(source.id, at);
        db.prepare("DELETE FROM plugin_registry_metadata_state WHERE sourceId=?").run(source.id);
        db.prepare("DELETE FROM plugin_registry_root_chain WHERE sourceId=?").run(source.id);
        db.prepare("DELETE FROM plugin_trust_records WHERE sourceId=?").run(source.id);
        db.prepare("DELETE FROM marketplace_cache WHERE sourceId=?").run(source.id);
      }
      db.prepare(`INSERT INTO plugin_sources(id,name,indexUrl,official,enabled,registryKeyId,registryPublicKey,createdAt,updatedAt)
        VALUES (?,?,?,0,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,indexUrl=excluded.indexUrl,
        official=0,enabled=excluded.enabled,registryKeyId=excluded.registryKeyId,registryPublicKey=excluded.registryPublicKey,updatedAt=excluded.updatedAt`)
        .run(source.id, source.name, source.indexUrl, source.enabled === false ? 0 : 1, source.registryKeyId, source.registryPublicKey, at, at);
    })();
    return this.listSources();
  }

  async index(sourceId: string): Promise<EcosystemIndex> {
    if (RESERVED_OFFICIAL_REGISTRY_SOURCE_IDS.has(sourceId) && officialTrustRootsFor(sourceId).length === 0) {
      throw Object.assign(new Error("Official Registry 未编译信任根，已安全禁用"), { code: "OFFICIAL_REGISTRY_TRUST_ROOT_MISSING" });
    }
    const source = this.listSources().find((item) => item.id === sourceId && item.enabled);
    if (!source) throw Object.assign(new Error("V2 Registry Source 不存在或已禁用"), { code: "REGISTRY_SOURCE_NOT_FOUND" });
    this.trust.assertSourceConfigured(source);
    const parsed = JSON.parse((await this.transport(source.indexUrl, 4 * 1024 * 1024)).toString("utf8")) as EcosystemIndex;
    if (parsed.protocolVersion !== 2 || !Array.isArray(parsed.publishers) || !Array.isArray(parsed.extensions)
      || parsed.rootRotations !== undefined && !Array.isArray(parsed.rootRotations)
      || parsed.advisories !== undefined && !Array.isArray(parsed.advisories)) {
      throw Object.assign(new Error("V2 Registry 元数据结构无效"), { code: "REGISTRY_METADATA_INVALID" });
    }
    const trust = this.trust.resolve(source, parsed.signerKeyId, parsed.rootRotations || []);
    const verifiedMetadata = this.metadataGuard.validate(sourceId, parsed, trust.signer.publicKey);
    const extensionIds = new Set<string>();
    for (const extension of parsed.extensions) {
      if (extensionIds.has(extension.id) || !extension.id.startsWith(`${extension.publisher}.`)) throw Object.assign(new Error("Registry extension namespace 或 ID 重复"), { code: "REGISTRY_METADATA_INVALID" });
      extensionIds.add(extension.id); const versions = new Set<string>();
      for (const version of extension.versions) {
        if (versions.has(version.version) || !/^[a-f0-9]{64}$/.test(version.sha256) || !version.signature) throw Object.assign(new Error("Registry version 元数据无效或重复"), { code: "REGISTRY_METADATA_INVALID" });
        versions.add(version.version);
      }
      const previous = getDb().prepare("SELECT metadataJson FROM marketplace_cache WHERE sourceId=? AND extensionId=?").get(sourceId, extension.id) as { metadataJson: string } | undefined;
      if (previous) {
        const old = JSON.parse(previous.metadataJson) as EcosystemExtension;
        for (const version of old.versions) {
          const replacement = extension.versions.find((item) => item.version === version.version);
          if (replacement && (replacement.sha256 !== version.sha256 || replacement.signature !== version.signature)) throw Object.assign(new Error(`Registry 试图覆盖不可变版本: ${extension.id}@${version.version}`), { code: "REGISTRY_IMMUTABILITY_VIOLATION" });
        }
      }
    }
    const now = new Date().toISOString();
    const db = getDb();
    db.transaction(() => {
      // fetch 与写入之间可能有并发刷新，必须在同一事务内重新执行防降级检查。
      this.metadataGuard.assertCurrent(verifiedMetadata);
      if (source.official) {
        db.prepare(`INSERT INTO plugin_sources(id,name,indexUrl,official,enabled,registryKeyId,registryPublicKey,createdAt,updatedAt)
          VALUES (?,?,?,1,1,NULL,NULL,?,?)
          ON CONFLICT(id) DO UPDATE SET name=excluded.name,indexUrl=excluded.indexUrl,official=1,enabled=1,
          registryKeyId=NULL,registryPublicKey=NULL,updatedAt=excluded.updatedAt`)
          .run(source.id, source.name, source.indexUrl, now, now);
      }
      this.trust.persist(sourceId, trust, now);
      this.metadataGuard.persist(verifiedMetadata, now);
      const putExtension = db.prepare(`INSERT INTO marketplace_cache(sourceId,extensionId,metadataJson,fetchedAt) VALUES (?,?,?,?)
        ON CONFLICT(sourceId,extensionId) DO UPDATE SET metadataJson=excluded.metadataJson,fetchedAt=excluded.fetchedAt`);
      for (const extension of parsed.extensions) putExtension.run(sourceId, extension.id, JSON.stringify(extension), now);
      const putKey = db.prepare(`INSERT INTO plugin_trust_records(sourceId,publisher,keyId,publicKey,state,validFrom,validUntil,revokedAt,updatedAt)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(sourceId,keyId) DO UPDATE SET publisher=excluded.publisher,publicKey=excluded.publicKey,state=excluded.state,validFrom=excluded.validFrom,validUntil=excluded.validUntil,revokedAt=excluded.revokedAt,updatedAt=excluded.updatedAt`);
      for (const key of parsed.publishers) putKey.run(sourceId, key.publisher, key.keyId, key.publicKey, key.state,
        key.validFrom || null, key.validUntil || null, key.state === "revoked" ? now : null, now);
    })();
    this.metadataGuard.assertCurrent(verifiedMetadata);
    this.advisories.apply(sourceId, parsed.advisories || [], trust.chain);
    return parsed;
  }

  /** Slot 0 is the icon, 1 and up are the screenshots. Official sources only; the verified index pins the bytes. */
  async image(sourceId: string, extensionId: string, slot: number): Promise<ExtensionImage> {
    const source = this.listSources().find((item) => item.id === sourceId && item.enabled && item.official);
    const row = source && getDb().prepare("SELECT metadataJson FROM marketplace_cache WHERE sourceId=? AND extensionId=?")
      .get(sourceId, extensionId) as { metadataJson: string } | undefined;
    const extension = row ? JSON.parse(row.metadataJson) as EcosystemExtension : undefined;
    const image = slot === 0 ? extension?.icon : Array.isArray(extension?.screenshots) ? extension.screenshots.slice(0, EXTENSION_IMAGE_LIMITS.screenshots)[slot - 1] : undefined;
    if (!source || !image || typeof image.url !== "string" || !/^[a-f0-9]{64}$/.test(image.sha256)) throw extensionImageError("图片不存在", "PLUGIN_IMAGE_NOT_FOUND");
    let url: URL;
    const base = new URL(".", source.indexUrl);
    try { url = new URL(image.url, source.indexUrl); } catch { throw extensionImageError("图片地址无效", "PLUGIN_IMAGE_NOT_FOUND"); }
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || url.username || url.password) {
      throw extensionImageError("图片必须来自扩展源自己的目录", "PLUGIN_IMAGE_SOURCE_DENIED");
    }
    const cached = this.images.get(image.sha256);
    if (cached) return cached;
    const bytes = await this.transport(url.href, slot === 0 ? EXTENSION_IMAGE_LIMITS.iconBytes : EXTENSION_IMAGE_LIMITS.screenshotBytes);
    if (sha256(bytes) !== image.sha256) throw extensionImageError("图片与签名目录不一致", "REGISTRY_CHECKSUM_MISMATCH");
    const verified = checkExtensionImage(bytes, slot);
    if (this.images.size >= 32) this.images.delete(this.images.keys().next().value!);
    this.images.set(image.sha256, verified);
    return verified;
  }

  async download(sourceId: string, extensionId: string, requestedVersion?: string): Promise<{
    bytes: Buffer;
    extension: EcosystemExtension;
    version: EcosystemVersion;
    advisoryStatus: ReturnType<SecurityAdvisoryService["versionStatus"]>;
  }> {
    const index = await this.index(sourceId);
    const extension = index.extensions.find((item) => item.id === extensionId);
    if (!extension) throw Object.assign(new Error("Registry 中不存在该插件"), { code: "REGISTRY_PLUGIN_NOT_FOUND" });
    const versions = [...extension.versions].sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
    const version = versions.find((item) => item.version === requestedVersion) || (!requestedVersion ? versions[0] : undefined);
    if (!version) throw Object.assign(new Error("插件版本不存在"), { code: "PLUGIN_INCOMPATIBLE" });
    this.advisories.assertInstallAllowed(extensionId, version.version);
    const platform = currentPluginRuntimePlatform();
    const runtimePlatforms = version.runtimePlatform || version.platforms;
    if (!nowenVersionSatisfies(version.nowen) || runtimePlatforms?.length && !runtimePlatforms.includes(platform)) throw Object.assign(new Error("插件与当前 Nowen/Runtime 平台不兼容"), { code: "PLUGIN_INCOMPATIBLE" });
    const key = index.publishers.find((item) => item.publisher === extension.publisher && item.keyId === version.publisherKeyId);
    const time = Date.now();
    if (!key || key.state !== "active" || key.validFrom && Date.parse(key.validFrom) > time || key.validUntil && Date.parse(key.validUntil) < time) throw Object.assign(new Error("Publisher 签名密钥不可用或已撤销"), { code: "PUBLISHER_KEY_REVOKED" });
    if ((version.apiVersion === 4 || key.extensionId !== undefined) && key.extensionId !== extensionId) {
      throw Object.assign(new Error("Publisher 签名密钥未授权此插件"), { code: "PLUGIN_SIGNATURE_INVALID" });
    }
    const bytes = await this.transport(version.artifactUrl, PACKAGE_LIMITS.compressedBytes);
    if (sha256(bytes) !== version.sha256.toLowerCase()) throw Object.assign(new Error("插件 SHA256 不匹配"), { code: "REGISTRY_CHECKSUM_MISMATCH" });
    if (!verifyArtifactSignature(bytes, version.signature, key.publicKey)) throw Object.assign(new Error("插件 Publisher 签名无效"), { code: "PLUGIN_SIGNATURE_INVALID" });
    const advisoryStatus = this.advisories.assertInstallAllowed(extensionId, version.version);
    return { bytes, extension, version, advisoryStatus };
  }
}
