import crypto from "crypto";
import fs from "fs";
import path from "path";
import { getDb } from "../db/schema";
import { CLOUDFLARE_ATTACHMENT_MAX_BYTES, getRuntimeAttachmentStorage, type RuntimeAttachmentStorage } from "./attachment-runtime-storage";

const SETTING_KEY = "attachmentStorage:config";
const DATA_DIR = process.env.ELECTRON_USER_DATA || path.join(process.cwd(), "data");
const ATTACHMENTS_DIR = path.join(DATA_DIR, "attachments");

type StorageDriver = "local" | "s3" | "do-sqlite";

export type AttachmentStorageErrorCode =
  | "ATTACHMENT_STORAGE_NOT_WRITABLE"
  | "ATTACHMENT_STORAGE_PERMISSION_DENIED"
  | "ATTACHMENT_STORAGE_NO_SPACE"
  | "ATTACHMENT_STORAGE_CONFIG_INVALID";

export interface AttachmentStorageHealth {
  ok: boolean;
  driver: StorageDriver;
  code?: AttachmentStorageErrorCode;
  error?: string;
}

class AttachmentStorageError extends Error {
  constructor(
    readonly code: AttachmentStorageErrorCode,
    message: string,
    readonly causeCode?: string,
  ) {
    super(message);
    this.name = "AttachmentStorageError";
  }
}

interface S3Config {
  directDownload: boolean;
  directPreview: boolean;
  customDomain: string;
  customDomainPublic: boolean;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix: string;
}

export interface ObjectStorageConfigPublic {
  directDownload: boolean;
  directPreview: boolean;
  customDomain: string;
  customDomainPublic: boolean;
  enabled: boolean;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  prefix: string;
  secretAccessKeySet: boolean;
  source: "settings" | "env" | "default";
  updatedAt: string | null;
}

export interface WriteObjectStorageConfigInput {
  directDownload?: boolean;
  directPreview?: boolean;
  customDomain?: string;
  customDomainPublic?: boolean;
  enabled: boolean;
  endpoint: string;
  region?: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey?: string;
  prefix?: string;
}

export interface AttachmentStorageInfo {
  driver: StorageDriver;
  localDir: string;
  bucket?: string;
  endpoint?: string;
  customDomain?: string;
  prefix?: string;
  migrationCommand?: string;
}

export function normalizeS3CustomDomain(raw: string | undefined | null): string {
  return String(raw || "").trim().replace(/\/+$/, "");
}

export function validateS3CustomDomain(raw: string | undefined | null): string | null {
  const normalized = normalizeS3CustomDomain(raw);
  if (!normalized) return null;
  if (/\s/.test(normalized)) {
    return "自定义域名不能包含空白字符";
  }
  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    return "自定义域名必须是有效的 http:// 或 https:// 地址";
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    return "自定义域名仅支持 http:// 或 https:// 协议";
  }
  if (url.username || url.password || url.search || url.hash || normalized.includes("?") || normalized.includes("#")) {
    return "自定义域名不能包含凭据、查询参数或锚点";
  }
  if (!/^[a-z0-9.:[\]-]+$/i.test(url.host)) {
    return "自定义域名主机名格式无效";
  }
  const pathStart = normalized.indexOf("/", normalized.indexOf("://") + 3);
  if (pathStart >= 0) {
    const rawPath = normalized.slice(pathStart);
    if (rawPath.includes("//") || rawPath.split("/").some((part) => part === "." || part === "..")) {
      return "自定义域名路径格式无效";
    }
  }
  return null;
}

function env(name: string): string {
  return (process.env[name] || "").trim();
}

// Avoid running synchronous scrypt for every image and every video seek on low-power hosts.
// Only the derived key is reused. Storage config, permissions and object paths remain live.
let cachedCipherKey: { fingerprint: string; key: Buffer } | undefined;
function deriveCipherKey(): Buffer {
  const secret = process.env.JWT_SECRET || "nowen-note-default-secret";
  const fingerprint = crypto.createHash("sha256").update(secret).digest("hex");
  if (cachedCipherKey?.fingerprint === fingerprint) return cachedCipherKey.key;
  const key = crypto.scryptSync(secret, "nowen-attachment-storage-v1", 32);
  cachedCipherKey = { fingerprint, key };
  return key;
}

function encryptSecret(plain: string): string {
  if (!plain) return "";
  const key = deriveCipherKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${enc.toString("base64")}`;
}

function decryptSecret(encoded: string): string {
  if (!encoded || !encoded.startsWith("v1:")) return "";
  try {
    const [, ivB64, tagB64, dataB64] = encoded.split(":");
    const decipher = crypto.createDecipheriv("aes-256-gcm", deriveCipherKey(), Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    const dec = Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]);
    return dec.toString("utf8");
  } catch (err) {
    console.warn("[attachment-storage] decrypt secret failed:", err);
    return "";
  }
}

function getDriver(): StorageDriver {
  const raw = env("ATTACHMENT_STORAGE").toLowerCase();
  return raw === "s3" || raw === "r2" || raw === "minio" ? "s3" : "local";
}

function getEnvS3Config(): (S3Config & { updatedAt: null }) | null {
  if (getDriver() !== "s3") return null;
  const endpoint = env("S3_ENDPOINT").replace(/\/+$/, "");
  const region = env("S3_REGION") || "auto";
  const bucket = env("S3_BUCKET");
  const accessKeyId = env("S3_ACCESS_KEY_ID");
  const secretAccessKey = env("S3_SECRET_ACCESS_KEY");
  const prefix = env("S3_PREFIX").replace(/^\/+|\/+$/g, "");
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    console.warn("[attachment-storage] S3 mode is incomplete; falling back to local storage");
    return null;
  }
  const directDownload = /^(1|true|yes)$/i.test(env("S3_DIRECT_DOWNLOAD"));
  const directPreview = /^(1|true|yes)$/i.test(env("S3_DIRECT_PREVIEW"));
  const customDomain = normalizeS3CustomDomain(env("S3_CUSTOM_DOMAIN"));
  const customDomainPublic = /^(1|true|yes)$/i.test(env("S3_CUSTOM_DOMAIN_PUBLIC"));
  return {
    endpoint,
    region,
    bucket,
    accessKeyId,
    secretAccessKey,
    prefix,
    directDownload,
    directPreview,
    customDomain,
    customDomainPublic,
    updatedAt: null,
  };
}

function readPersistedObjectStorageConfig(): (S3Config & { enabled: boolean; useEnvSecret: boolean; updatedAt: string | null }) | null {
  try {
    const row = getDb()
      .prepare("SELECT value, updatedAt FROM system_settings WHERE key = ?")
      .get(SETTING_KEY) as { value: string; updatedAt: string } | undefined;
    if (!row) return null;
    const parsed = JSON.parse(row.value || "{}") as Partial<S3Config> & {
      enabled?: boolean;
      secretAccessKeyEnc?: string;
      useEnvSecret?: boolean;
    };
    const envCfg = parsed.useEnvSecret ? getEnvS3Config() : null;
    const useEnvSecret = !!envCfg && parsed.endpoint === envCfg.endpoint
      && parsed.bucket === envCfg.bucket && parsed.accessKeyId === envCfg.accessKeyId;
    return {
      useEnvSecret,
      enabled: parsed.enabled === true,
      directDownload: parsed.directDownload === true,
      directPreview: parsed.directPreview === true,
      customDomain: parsed.customDomain === undefined
        ? (useEnvSecret ? envCfg.customDomain : "")
        : normalizeS3CustomDomain(parsed.customDomain),
      customDomainPublic: parsed.customDomainPublic === undefined
        ? (useEnvSecret ? envCfg.customDomainPublic : false)
        : parsed.customDomainPublic === true,
      endpoint: String(parsed.endpoint || "").trim().replace(/\/+$/, ""),
      region: String(parsed.region || "auto").trim() || "auto",
      bucket: String(parsed.bucket || "").trim(),
      accessKeyId: String(parsed.accessKeyId || "").trim(),
      secretAccessKey: useEnvSecret ? envCfg.secretAccessKey : decryptSecret(parsed.secretAccessKeyEnc || ""),
      prefix: String(parsed.prefix || "").trim().replace(/^\/+|\/+$/g, ""),
      updatedAt: row.updatedAt || null,
    };
  } catch (err) {
    console.warn("[attachment-storage] read persisted config failed:", err);
    return null;
  }
}

function getS3Config(): S3Config | null {
  const saved = readPersistedObjectStorageConfig();
  if (saved) {
    if (!saved.enabled) return null;
    if (!saved.endpoint || !saved.bucket || !saved.accessKeyId || !saved.secretAccessKey) {
      console.warn("[attachment-storage] saved S3 mode is incomplete; falling back to local storage");
      return null;
    }
    return saved;
  }
  return getEnvS3Config();
}

function getAttachmentStorageConfigurationIssue(): string | null {
  if (getRuntimeAttachmentStorage()) return null;
  const saved = readPersistedObjectStorageConfig();
  if (saved) {
    if (!saved.enabled) return null;
    if (!saved.endpoint || !saved.bucket || !saved.accessKeyId || !saved.secretAccessKey) {
      return "已启用对象存储，但配置不完整或密钥无法解密";
    }
    return null;
  }

  if (getDriver() === "s3" && !getEnvS3Config()) {
    return "环境变量要求使用对象存储，但 S3/MinIO 配置不完整";
  }
  return null;
}

export function classifyAttachmentStorageError(error: unknown): {
  code: AttachmentStorageErrorCode;
  message: string;
  errno?: string;
} {
  if (error instanceof AttachmentStorageError) {
    return {
      code: error.code,
      message: error.message,
      errno: error.causeCode,
    };
  }

  const errno = (error as NodeJS.ErrnoException)?.code;
  const message = error instanceof Error ? error.message : String(error);
  if (errno === "EACCES" || errno === "EPERM" || errno === "EROFS") {
    return { code: "ATTACHMENT_STORAGE_PERMISSION_DENIED", message, errno };
  }
  if (errno === "ENOSPC" || errno === "EDQUOT") {
    return { code: "ATTACHMENT_STORAGE_NO_SPACE", message, errno };
  }
  if (/S3 (PUT|GET|HEAD|DELETE) failed: (401|403)|credential|signature|decrypt|配置不完整|密钥无法解密/i.test(message)) {
    return { code: "ATTACHMENT_STORAGE_CONFIG_INVALID", message, errno };
  }
  return { code: "ATTACHMENT_STORAGE_NOT_WRITABLE", message, errno };
}

function encodePathSegment(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (ch) =>
    `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function objectKey(relPath: string, cfg: S3Config): string {
  const clean = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const key = cfg.prefix ? `${cfg.prefix}/${clean}` : clean;
  return key
    .split("/")
    .filter(Boolean)
    .map(encodePathSegment)
    .join("/");
}

function objectUrl(relPath: string, cfg: S3Config): URL {
  return new URL(`${cfg.endpoint}/${encodePathSegment(cfg.bucket)}/${objectKey(relPath, cfg)}`);
}

function directObjectUrl(relPath: string, cfg: S3Config): URL {
  if (cfg.customDomain) {
    if (validateS3CustomDomain(cfg.customDomain)) {
      throw new Error("Invalid customDomain");
    }
    return new URL(`${cfg.customDomain}/${objectKey(relPath, cfg)}`);
  }
  return objectUrl(relPath, cfg);
}

async function sha256Hex(data: Buffer | string): Promise<string> {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data).digest();
}

function yyyymmdd(date: Date): string {
  return date.toISOString().slice(0, 10).replace(/-/g, "");
}

function amzDate(date: Date): string {
  return `${yyyymmdd(date)}T${date.toISOString().slice(11, 19).replace(/:/g, "")}Z`;
}

function signingKey(secret: string, date: string, region: string): Buffer {
  const kDate = hmac(`AWS4${secret}`, date);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, "s3");
  return hmac(kService, "aws4_request");
}

/** Only expose a validated origin to the SPA's connect-src policy. */
export function directAttachmentConnectOrigin(): string {
  const cfg = getRuntimeAttachmentStorage() ? null : getS3Config();
  if (!cfg || (!cfg.directPreview && !cfg.directDownload)) return "";
  if (cfg.customDomain && validateS3CustomDomain(cfg.customDomain)) return "";
  try {
    const url = new URL(cfg.customDomain || cfg.endpoint);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash
      && /^[a-z0-9.:[\]-]+$/i.test(url.host) ? url.origin : "";
  } catch { return ""; }
}

/** Only call after authorizing access to the complete original. */
export async function getDirectAttachmentUrl(
  relPath: string,
  disposition: string,
  mode: "download" | "preview" | "file-link",
  contentType = "application/octet-stream",
): Promise<string | null> {
  if (getRuntimeAttachmentStorage() || !relPath.trim() || relPath.split(/[\\/]/).some(part => !part || part === "." || part === "..")) {
    return null;
  }
  const cfg = getS3Config();
  if (!cfg) return null;
  // An ordinary file link is a preview entry point that triggers a file download.
  if (mode !== "download" && !cfg.directPreview) return null;
  if (mode !== "preview" && !cfg.directDownload) return null;
  let url: URL;
  try { url = directObjectUrl(relPath, cfg); } catch { return null; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;

  // Migrations leave local copies. Only these need a HEAD before skipping the normal GET/404 fallback.
  if (localAttachmentFile(relPath)) {
    const remote = await signedFetch("HEAD", relPath, cfg).catch(() => null);
    if (!remote?.ok) return null;
  }

  // Public / CDN custom domains serve the bucket directly without S3 SigV4 query authentication.
  if (cfg.customDomain && cfg.customDomainPublic) {
    return url.href;
  }

  const now = new Date();
  const date = yyyymmdd(now);
  const scope = `${date}/${cfg.region}/s3/aws4_request`;
  const params: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${cfg.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate(now),
    "X-Amz-Expires": "60",
    "X-Amz-SignedHeaders": "host",
    "response-cache-control": "private, no-store",
    "response-content-disposition": disposition,
    "response-content-type": contentType,
  };
  // SigV4 requires RFC 3986 escaping (%20, never '+') and the exact query sent on the wire.
  const query = Object.keys(params).sort().map(key => `${key}=${encodePathSegment(params[key])}`).join("&");
  const canonical = ["GET", url.pathname, query, `host:${url.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = [params["X-Amz-Algorithm"], params["X-Amz-Date"], scope, await sha256Hex(canonical)].join("\n");
  const signature = hmac(signingKey(cfg.secretAccessKey, date, cfg.region), toSign).toString("hex");
  url.search = `${query}&X-Amz-Signature=${signature}`;
  return url.href;
}

async function signedFetch(
  method: "GET" | "PUT" | "DELETE" | "HEAD",
  relPath: string,
  cfg: S3Config,
  body?: Buffer | { filePath: string; size: number; sha256: string },
  contentType?: string,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  const url = objectUrl(relPath, cfg);
  const now = new Date();
  const date = yyyymmdd(now);
  const fileBody = body && !Buffer.isBuffer(body) ? body : undefined;
  const payloadHash = fileBody ? fileBody.sha256 : await sha256Hex(body as Buffer || "");
  const headers: Record<string, string> = {
    host: url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate(now),
  };
  if (contentType) headers["content-type"] = contentType;
  if (fileBody) headers["content-length"] = String(fileBody.size);
    if (extraHeaders) {
      for (const [k, v] of Object.entries(extraHeaders)) {
        headers[k.toLowerCase()] = v;
      }
    }

  const sorted = Object.keys(headers).sort();
  const canonicalHeaders = sorted.map((k) => `${k}:${headers[k]}\n`).join("");
  const signedHeaders = sorted.join(";");
  const canonicalRequest = [
    method,
    url.pathname,
    url.searchParams.toString(),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope = `${date}/${cfg.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    headers["x-amz-date"],
    scope,
    await sha256Hex(canonicalRequest),
  ].join("\n");
  const signature = crypto
    .createHmac("sha256", signingKey(cfg.secretAccessKey, date, cfg.region))
    .update(stringToSign)
    .digest("hex");

  const res = await fetch(url, {
    method,
    headers: {
      ...headers,
      Authorization:
        `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, ` +
        `SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body: fileBody ? fs.createReadStream(fileBody.filePath) : body as BodyInit | undefined,
    ...(fileBody ? { duplex: "half" } : {}),
  } as RequestInit);
  return res;
}

/**
 * 返回当前月份路径，格式 YYYY/MM。
 * 用于新上传附件的子目录归档。
 */
export function getUploadMonthPath(date = new Date()): string {
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${year}/${month}`;
}

export function ensureAttachmentsDir(): string {
  if (!fs.existsSync(ATTACHMENTS_DIR)) {
    fs.mkdirSync(ATTACHMENTS_DIR, { recursive: true });
  }
  return ATTACHMENTS_DIR;
}

export function getAttachmentsDir(): string {
  return ATTACHMENTS_DIR;
}

export function getAttachmentStorageInfo(): AttachmentStorageInfo {
  if (getRuntimeAttachmentStorage()) return { driver: "do-sqlite", localDir: ATTACHMENTS_DIR };
  const cfg = getS3Config();
  if (!cfg) return { driver: "local", localDir: ATTACHMENTS_DIR };
  return {
    driver: "s3",
    localDir: ATTACHMENTS_DIR,
    bucket: cfg.bucket,
    endpoint: cfg.endpoint,
    ...(cfg.customDomain ? { customDomain: cfg.customDomain } : {}),
    prefix: cfg.prefix,
    migrationCommand: "npm run migrate:attachments:object -- --dry-run",
  };
}

export function readObjectStorageConfigPublic(): ObjectStorageConfigPublic {
  const saved = readPersistedObjectStorageConfig();
  if (saved) {
    return {
      enabled: saved.enabled,
      directDownload: saved.directDownload,
      directPreview: saved.directPreview,
      customDomain: saved.customDomain,
      customDomainPublic: saved.customDomainPublic,
      endpoint: saved.endpoint,
      region: saved.region,
      bucket: saved.bucket,
      accessKeyId: saved.accessKeyId,
      prefix: saved.prefix,
      secretAccessKeySet: !!saved.secretAccessKey,
      source: "settings",
      updatedAt: saved.updatedAt,
    };
  }

  const envCfg = getEnvS3Config();
  if (envCfg) {
    return {
      enabled: true,
      directDownload: envCfg.directDownload,
      directPreview: envCfg.directPreview,
      customDomain: envCfg.customDomain,
      customDomainPublic: envCfg.customDomainPublic,
      endpoint: envCfg.endpoint,
      region: envCfg.region,
      bucket: envCfg.bucket,
      accessKeyId: envCfg.accessKeyId,
      prefix: envCfg.prefix,
      secretAccessKeySet: !!envCfg.secretAccessKey,
      source: "env",
      updatedAt: null,
    };
  }

  return {
    enabled: false,
    directDownload: false,
    directPreview: false,
    customDomain: "",
    customDomainPublic: false,
    endpoint: "",
    region: "auto",
    bucket: "",
    accessKeyId: "",
    prefix: "",
    secretAccessKeySet: false,
    source: "default",
    updatedAt: null,
  };
}

export function writeObjectStorageConfig(input: WriteObjectStorageConfigInput): ObjectStorageConfigPublic {
  const current = readPersistedObjectStorageConfig();
  // Toggling direct downloads must neither clear an environment key nor copy it to SQLite.
  const envCfg = !current || current.useEnvSecret ? getEnvS3Config() : null;
  const useEnvSecret = input.secretAccessKey === undefined && !!envCfg && input.endpoint === envCfg.endpoint
    && input.bucket === envCfg.bucket && input.accessKeyId === envCfg.accessKeyId;
  const secretAccessKey = input.secretAccessKey ?? (current?.useEnvSecret ? "" : current?.secretAccessKey);
  const value = JSON.stringify({
    enabled: !!input.enabled,
    useEnvSecret,
    directDownload: input.directDownload === undefined
      ? current?.directDownload ?? (useEnvSecret ? envCfg.directDownload : false)
      : input.directDownload === true,
    directPreview: input.directPreview === undefined
      ? current?.directPreview ?? (useEnvSecret ? envCfg.directPreview : false)
      : input.directPreview === true,
    customDomain: input.customDomain === undefined
      ? current?.customDomain ?? (useEnvSecret ? envCfg.customDomain : "")
      : normalizeS3CustomDomain(input.customDomain),
    customDomainPublic: input.customDomainPublic === undefined
      ? current?.customDomainPublic ?? (useEnvSecret ? envCfg.customDomainPublic : false)
      : input.customDomainPublic === true,
    endpoint: (input.endpoint || "").trim().replace(/\/+$/, ""),
    region: (input.region || "auto").trim() || "auto",
    bucket: (input.bucket || "").trim(),
    accessKeyId: (input.accessKeyId || "").trim(),
    secretAccessKeyEnc: secretAccessKey ? encryptSecret(secretAccessKey) : "",
    prefix: (input.prefix || "").trim().replace(/^\/+|\/+$/g, ""),
  });

  getDb()
    .prepare(
      `INSERT INTO system_settings (key, value, updatedAt)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = datetime('now')`,
    )
    .run(SETTING_KEY, value);

  return readObjectStorageConfigPublic();
}

export function deleteObjectStorageConfig(): ObjectStorageConfigPublic {
  getDb().prepare("DELETE FROM system_settings WHERE key = ?").run(SETTING_KEY);
  return readObjectStorageConfigPublic();
}

export async function probeAttachmentStorage(): Promise<AttachmentStorageHealth> {
  const runtimeStorage = getRuntimeAttachmentStorage();
  if (runtimeStorage) {
    const key = `.nowen-note-probe/${Date.now()}-${crypto.randomBytes(4).toString("hex")}.txt`;
    const payload = Buffer.from("nowen-note SQLite attachment storage probe");
    try {
      await putRuntimeAttachment(runtimeStorage, key, payload);
      const back = await runtimeStorage.get(key);
      if (!back || !Buffer.from(back).equals(payload)) {
        throw new AttachmentStorageError("ATTACHMENT_STORAGE_NOT_WRITABLE", "SQLite 附件写入后读回校验不一致");
      }
      return { ok: true, driver: "do-sqlite" };
    } catch (error) {
      const classified = classifyAttachmentStorageError(error);
      return { ok: false, driver: "do-sqlite", code: classified.code, error: classified.message };
    } finally {
      await runtimeStorage.delete(key).catch(() => undefined);
    }
  }
  const configIssue = getAttachmentStorageConfigurationIssue();
  if (configIssue) {
    return {
      ok: false,
      driver: "s3",
      code: "ATTACHMENT_STORAGE_CONFIG_INVALID",
      error: configIssue,
    };
  }

  const cfg = getS3Config();
  if (!cfg) {
    const dir = ensureAttachmentsDir();
    const probeName = ".nowen-storage-probe-" + process.pid + "-" + Date.now() + "-" + crypto.randomBytes(4).toString("hex");
    const probePath = path.join(dir, probeName);
    const payload = Buffer.from("nowen-note attachment storage probe");
    try {
      fs.writeFileSync(probePath, payload, { flag: "wx" });
      const readBack = fs.readFileSync(probePath);
      if (!readBack.equals(payload)) {
        throw new Error("附件存储写入后读回校验不一致");
      }
      fs.unlinkSync(probePath);
      return { ok: true, driver: "local" };
    } catch (error) {
      try { fs.rmSync(probePath, { force: true }); } catch { /* ignore probe cleanup */ }
      const classified = classifyAttachmentStorageError(error);
      return {
        ok: false,
        driver: "local",
        code: classified.code,
        error: classified.message,
      };
    }
  }

  const probe = ".nowen-note-probe/" + Date.now() + "-" + crypto.randomBytes(4).toString("hex") + ".txt";
  const payload = Buffer.from("nowen-note object storage probe");
  let putSucceeded = false;
  try {
    const put = await signedFetch("PUT", probe, cfg, payload, "text/plain");
    if (!put.ok) {
      throw new AttachmentStorageError(
        put.status === 401 || put.status === 403
          ? "ATTACHMENT_STORAGE_CONFIG_INVALID"
          : "ATTACHMENT_STORAGE_NOT_WRITABLE",
        "S3 PUT failed: " + put.status + " " + await put.text().catch(() => ""),
      );
    }
    putSucceeded = true;

    const head = await signedFetch("HEAD", probe, cfg);
    if (!head.ok) {
      throw new AttachmentStorageError(
        head.status === 401 || head.status === 403
          ? "ATTACHMENT_STORAGE_CONFIG_INVALID"
          : "ATTACHMENT_STORAGE_NOT_WRITABLE",
        "S3 HEAD failed: " + head.status + " " + await head.text().catch(() => ""),
      );
    }

    const get = await signedFetch("GET", probe, cfg);
    if (!get.ok) {
      throw new AttachmentStorageError(
        get.status === 401 || get.status === 403
          ? "ATTACHMENT_STORAGE_CONFIG_INVALID"
          : "ATTACHMENT_STORAGE_NOT_WRITABLE",
        "S3 GET failed: " + get.status + " " + await get.text().catch(() => ""),
      );
    }
    const readBack = Buffer.from(await get.arrayBuffer());
    if (!readBack.equals(payload)) {
      throw new AttachmentStorageError(
        "ATTACHMENT_STORAGE_NOT_WRITABLE",
        "对象存储写入后读回校验不一致",
      );
    }

    return { ok: true, driver: "s3" };
  } catch (error) {
    const classified = classifyAttachmentStorageError(error);
    return {
      ok: false,
      driver: "s3",
      code: classified.code,
      error: classified.message,
    };
  } finally {
    if (putSucceeded) {
      try {
        const del = await signedFetch("DELETE", probe, cfg);
        if (!del.ok && del.status !== 404) {
          console.warn("[attachment-storage] probe cleanup failed:", del.status);
        }
      } catch (error) {
        console.warn("[attachment-storage] probe cleanup error:", error);
      }
    }
  }
}

export async function testObjectStorageConfig(): Promise<{ ok: boolean; error?: string }> {
  const health = await probeAttachmentStorage();
  if (health.driver === "local") {
    return { ok: false, error: "object storage is not enabled or config is incomplete" };
  }
  return health.ok ? { ok: true } : { ok: false, error: health.error };
}

export function isObjectAttachmentStorageEnabled(): boolean {
  return !!getRuntimeAttachmentStorage() || !!getS3Config();
}

async function putRuntimeAttachment(storage: RuntimeAttachmentStorage, key: string, bytes: Buffer): Promise<void> {
  try {
    await storage.put(key, bytes);
  } catch (error) {
    if (classifyAttachmentStorageError(error).code === "ATTACHMENT_STORAGE_NO_SPACE") {
      throw new AttachmentStorageError("ATTACHMENT_STORAGE_NO_SPACE", "Cloudflare 附件存储已达容量上限");
    }
    throw new AttachmentStorageError("ATTACHMENT_STORAGE_NOT_WRITABLE", "Cloudflare 附件存储暂不可写");
  }
}

export function getLocalAttachmentPath(relPath: string): string {
  return path.join(ATTACHMENTS_DIR, relPath);
}

/**
 * 只有普通文件才是可读取的附件对象。Sync V2 元数据先于二进制到达时 path 为空，
 * 空路径会解析成附件根目录；目录等异常路径一律视为对象不存在，避免 EISDIR。
 */
function localAttachmentFile(relPath: string): string | null {
  if (!relPath) return null;
  const abs = getLocalAttachmentPath(relPath);
  try {
    return fs.statSync(abs).isFile() ? abs : null;
  } catch {
    return null;
  }
}

export async function writeAttachmentObject(
  relPath: string,
  buffer: Buffer,
  contentType?: string,
): Promise<void> {
  const runtimeStorage = getRuntimeAttachmentStorage();
  if (runtimeStorage) {
    await putRuntimeAttachment(runtimeStorage, relPath, buffer);
    return;
  }
  const configIssue = getAttachmentStorageConfigurationIssue();
  if (configIssue) {
    throw new AttachmentStorageError(
      "ATTACHMENT_STORAGE_CONFIG_INVALID",
      configIssue,
    );
  }
  const cfg = getS3Config();
  if (!cfg) {
    ensureAttachmentsDir();
    const target = getLocalAttachmentPath(relPath);
    // 子目录路径（如 2026/06/xxx.jpg）需确保父目录存在
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // 写完再改名：磁盘写满或断电时，原来的文件不会被截断，也不会留下看似完整的半截文件。
    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, buffer, { flag: "wx" });
      fs.renameSync(temporary, target);
    } finally { fs.rmSync(temporary, { force: true }); }
    return;
  }
  const res = await signedFetch("PUT", relPath, cfg, buffer, contentType);
  if (!res.ok) {
    throw new Error(`S3 PUT failed: ${res.status} ${await res.text().catch(() => "")}`);
  }
}

/** Migration/large uploads reuse the same storage driver without retaining an asset Buffer. */
export async function writeAttachmentObjectFromFile(
  relPath: string,
  filePath: string,
  contentType?: string,
): Promise<void> {
  if (!relPath || path.isAbsolute(relPath) || relPath.split(/[\\/]/).some((part) => !part || part === "." || part === "..")) {
    throw new Error("Invalid attachment storage key");
  }
  const runtimeStorage = getRuntimeAttachmentStorage();
  if (runtimeStorage) {
    const stat = await fs.promises.lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Attachment source must be a regular file");
    if (stat.size > CLOUDFLARE_ATTACHMENT_MAX_BYTES) {
      throw new AttachmentStorageError("ATTACHMENT_STORAGE_NOT_WRITABLE", "Cloudflare 附件最多 8 MiB");
    }
    await putRuntimeAttachment(runtimeStorage, relPath, await fs.promises.readFile(filePath));
    return;
  }
  const issue = getAttachmentStorageConfigurationIssue();
  if (issue) throw new AttachmentStorageError("ATTACHMENT_STORAGE_CONFIG_INVALID", issue);
  const stat = await fs.promises.lstat(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Attachment source must be a regular file");
  const cfg = getS3Config();
  if (!cfg) {
    ensureAttachmentsDir();
    const destination = getLocalAttachmentPath(relPath);
    await fs.promises.mkdir(path.dirname(destination), { recursive: true });
    const temporary = `${destination}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.promises.copyFile(filePath, temporary, fs.constants.COPYFILE_EXCL);
      await fs.promises.rename(temporary, destination);
    } finally { await fs.promises.rm(temporary, { force: true }); }
    return;
  }
  const digest = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(filePath)) digest.update(chunk);
  const response = await signedFetch("PUT", relPath, cfg, { filePath, size: stat.size, sha256: digest.digest("hex") }, contentType);
  if (!response.ok) throw new Error(`S3 PUT failed: ${response.status}`);
}

export async function readAttachmentObject(relPath: string): Promise<Buffer | null> {
  // 空 key 在对象存储上指向桶根，不是附件对象。
  if (!relPath) return null;
  const runtimeStorage = getRuntimeAttachmentStorage();
  if (runtimeStorage) {
    const bytes = await runtimeStorage.get(relPath);
    return bytes ? Buffer.from(bytes) : null;
  }
  const cfg = getS3Config();
  if (!cfg) {
    const abs = localAttachmentFile(relPath);
    return abs ? fs.readFileSync(abs) : null;
  }
  const res = await signedFetch("GET", relPath, cfg);
  if (res.status === 404) {
    const abs = localAttachmentFile(relPath);
    return abs ? fs.readFileSync(abs) : null;
  }
  if (!res.ok) {
    throw new Error(`S3 GET failed: ${res.status} ${await res.text().catch(() => "")}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

export async function checkAttachmentObjectExists(relPath: string): Promise<{ exists: boolean; status?: number; error?: string }> {
  // 空 key 既不是本地文件（指向 ATTACHMENTS_DIR 目录），在对象存储上也会落到桶根。
  if (!relPath || !relPath.trim()) return { exists: false };
  const runtimeStorage = getRuntimeAttachmentStorage();
  if (runtimeStorage) {
    try {
      return { exists: (await runtimeStorage.size(relPath)) !== null };
    } catch (err: any) {
      return { exists: false, error: err?.message || String(err) };
    }
  }
  const configurationIssue = getAttachmentStorageConfigurationIssue();
  if (configurationIssue) return { exists: false, error: configurationIssue };
  const cfg = getS3Config();
  if (!cfg) {
    try {
      if (fs.statSync(getLocalAttachmentPath(relPath)).isFile()) return { exists: true };
      return { exists: false, error: "附件路径不是文件" };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { exists: false };
      return { exists: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  try {
    const res = await signedFetch("HEAD", relPath, cfg);
    if (res.ok) return { exists: true, status: res.status };
    if (res.status === 404) return { exists: false, status: res.status };
    return { exists: false, status: res.status, error: await res.text().catch(() => "") };
  } catch (err: any) {
    return { exists: false, error: err?.message || String(err) };
  }
}

export async function deleteAttachmentObject(relPath: string): Promise<void> {
  const runtimeStorage = getRuntimeAttachmentStorage();
  if (runtimeStorage) {
    await runtimeStorage.delete(relPath);
    return;
  }
  const cfg = getS3Config();
  if (cfg) {
    const res = await signedFetch("DELETE", relPath, cfg);
    if (!res.ok && res.status !== 404) {
      throw new Error(`S3 DELETE failed: ${res.status} ${await res.text().catch(() => "")}`);
    }
  }
  const abs = getLocalAttachmentPath(relPath);
  try {
    if (fs.existsSync(abs)) fs.unlinkSync(abs);
  } catch {
    /* best effort */
  }
}

export function readLocalAttachmentIfExists(relPath: string): Buffer | null {
  const abs = getLocalAttachmentPath(relPath);
  if (!fs.existsSync(abs)) return null;
  return fs.readFileSync(abs);
}

/**
 * 获取附件对象的字节大小。本地模式用 fs.stat，对象存储用 HEAD。
 * 用于视频 Range 请求前获取 Content-Length。
 */
export async function getAttachmentSize(relPath: string): Promise<number | null> {
  if (!relPath) return null;
  const runtimeStorage = getRuntimeAttachmentStorage();
  if (runtimeStorage) return runtimeStorage.size(relPath);
  const cfg = getS3Config();
  if (!cfg) {
    const abs = localAttachmentFile(relPath);
    if (!abs) return null;
    const stat = fs.statSync(abs);
    return stat.size;
  }
  try {
    const res = await signedFetch("HEAD", relPath, cfg);
    if (!res.ok) return null;
    const cl = res.headers.get("content-length");
    return cl ? parseInt(cl, 10) : null;
  } catch {
    return null;
  }
}

/**
 * 读取附件对象的指定字节范围 [start, end]（闭区间）。
 * 本地模式用 fs.createReadStream，对象存储用 S3 GET + Range header。
 */
export async function readAttachmentRange(
  relPath: string,
  start: number,
  end: number,
): Promise<Buffer | null> {
  if (!relPath) return null;
  const runtimeStorage = getRuntimeAttachmentStorage();
  if (runtimeStorage) {
    const bytes = await runtimeStorage.get(relPath, { start, end });
    return bytes ? Buffer.from(bytes) : null;
  }
  const cfg = getS3Config();
  if (!cfg) {
    const abs = localAttachmentFile(relPath);
    if (!abs) return null;
    const stat = fs.statSync(abs);
    const actualEnd = Math.min(end, stat.size - 1);
    const len = actualEnd - start + 1;
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(abs, 'r');
    try {
      fs.readSync(fd, buf, 0, len, start);
    } finally {
      fs.closeSync(fd);
    }
    return buf;
  }
  // 对象存储：GET + Range header
  const rangeValue = `bytes=${start}-${end}`;
  try {
    const res = await signedFetch("GET", relPath, cfg, undefined, undefined, {
      range: rangeValue,
    });
    if (res.status === 416) return null;
    if (!res.ok) {
      console.warn(`[attachment-storage] S3 Range GET failed: ${res.status}`);
      return null;
    }
    return Buffer.from(await res.arrayBuffer());
  } catch (err: any) {
    console.warn(`[attachment-storage] S3 Range GET error:`, err?.message || err);
    return null;
  }
}

/** A maintenance pass must not switch buckets or silently fall back to the local driver. */
export function maintenanceStorage() {
  if (getAttachmentStorageConfigurationIssue()) throw new Error("Attachment storage configuration unavailable");
  const runtime = getRuntimeAttachmentStorage();
  const cfg = runtime ? null : getS3Config();
  const key = crypto.createHash("sha256").update(JSON.stringify(getAttachmentStorageInfo())).digest("hex");
  async function inspect(rel: string, verify: boolean): Promise<{ size: number; hash: string; identity: string; etag: string } | null> {
    if (runtime) {
      const data = await runtime.get(rel);
      if (!data) return null;
      const hash = crypto.createHash("sha256").update(Buffer.from(data)).digest("hex");
      return { size: data.byteLength, hash, identity: hash, etag: "" };
    }
    if (!cfg) return null;
    const response = await signedFetch(verify ? "GET" : "HEAD", rel, cfg);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Cannot inspect attachment object");
    const etag = response.headers.get("etag") || "";
    if (!verify && (!etag || !response.headers.has("content-length"))) return inspect(rel, true);
    let size = Number(response.headers.get("content-length"));
    let hash = "";
    if (verify) {
      if (!response.body) throw new Error("Missing object response");
      const digest = crypto.createHash("sha256");
      const reader = response.body.getReader();
      size = 0;
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.length;
        digest.update(part.value);
      }
      hash = digest.digest("hex");
    }
    if (!Number.isSafeInteger(size) || size < 0) throw new Error("Missing object size");
    return { size, hash, identity: JSON.stringify([size, etag || hash]), etag };
  }
  async function remove(rel: string, identity: string, stillSafe: () => boolean) {
    const current = await inspect(rel, false);
    if (!current) return false;
    if (current.identity !== identity || !stillSafe()) throw new Error("Attachment changed");
    if (runtime) await runtime.delete(rel);
    else if (cfg) {
      const response = await signedFetch("DELETE", rel, cfg, undefined, undefined,
        current.etag ? { "If-Match": current.etag } : undefined);
      if (response.status === 404) return false;
      if (!response.ok) throw new Error("Object deletion failed");
    }
    if (await inspect(rel, false)) throw new Error("Object still exists");
    return true;
  }
  return { key, remote: !!(runtime || cfg), runtime: !!runtime, inspect, remove };
}
