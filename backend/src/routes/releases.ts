/**
 * GitHub Releases 代理。
 *
 * 成功结果缓存 15 分钟，失败缓存 5 分钟；支持 ETag 与 stale-while-error。
 * 除了公开路由，系统在线升级预检也复用同一个缓存函数，避免对 GitHub 重复外呼。
 */
import { Hono } from "hono";
import { fetchVerifiedR2Mirror } from "./release-r2-mirror.js";

const router = new Hono();
const GITHUB_OWNER = process.env.NOWEN_RELEASE_OWNER || "cropflre";
const GITHUB_REPO = process.env.NOWEN_RELEASE_REPO || "nowen-note";
const GITHUB_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const GITHUB_CONTRIBUTORS_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contributors?per_page=100`;
const GITHUB_LATEST_RELEASE_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const GITHUB_TOKEN = (process.env.NOWEN_GITHUB_TOKEN || process.env.GITHUB_TOKEN || "").trim();
const CACHE_TTL_MS = parseTtl(process.env.NOWEN_RELEASE_CACHE_MS, 15 * 60_000);
const CONTRIBUTORS_CACHE_TTL_MS = parseTtl(process.env.NOWEN_CONTRIBUTORS_CACHE_MS, 60 * 60_000);
const FAIL_CACHE_TTL_MS = parseTtl(process.env.NOWEN_RELEASE_FAIL_CACHE_MS, 5 * 60_000);
const FETCH_TIMEOUT_MS = 5_000;
const IGNORED_CONTRIBUTOR_LOGINS = new Set(["web-flow"]);

function parseTtl(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 1000) return fallback;
  return value;
}

export interface ReleaseAsset {
  name: string;
  size: number;
  contentType: string;
  browserDownloadUrl: string;
}

export interface LatestRelease {
  available: true;
  tag: string;
  version: string;
  name: string;
  htmlUrl: string;
  publishedAt: string;
  prerelease: boolean;
  draft: boolean;
  body?: string;
  assets: ReleaseAsset[];
}

export interface ReleaseUnavailable {
  available: false;
  reason: string;
}

export type LatestReleasePayload = LatestRelease | ReleaseUnavailable;

export interface GitHubContributorItem {
  login: string;
  avatarUrl: string;
  htmlUrl: string;
  contributions: number;
}

export interface ContributorsAvailable {
  available: true;
  contributors: GitHubContributorItem[];
}

export interface ContributorsUnavailable {
  available: false;
  reason: string;
}

export type ContributorsPayload = ContributorsAvailable | ContributorsUnavailable;

let lastSuccess: { payload: LatestRelease; etag: string | null } | null = null;
let current: { at: number; ttl: number; payload: LatestReleasePayload } | null = null;
let inFlight: Promise<LatestReleasePayload> | null = null;

let lastContributorsSuccess: { payload: ContributorsAvailable; etag: string | null } | null = null;
let currentContributors: { at: number; ttl: number; payload: ContributorsPayload } | null = null;
let inFlightContributors: Promise<ContributorsPayload> | null = null;

function isTrustedGitHubUrl(raw: string | undefined, expectedHost: string): string {
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" || parsed.hostname !== expectedHost) return "";
    return parsed.href;
  } catch {
    return "";
  }
}

export function parseGitHubContributorsPayload(raw: unknown): GitHubContributorItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const items: GitHubContributorItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (record.type !== "User") continue;
    const login = typeof record.login === "string" ? record.login.trim() : "";
    if (!login) continue;
    const normalized = login.toLowerCase();
    if (normalized.endsWith("[bot]") || IGNORED_CONTRIBUTOR_LOGINS.has(normalized)) continue;
    if (seen.has(normalized)) continue;
    const htmlUrl = isTrustedGitHubUrl(
      typeof record.html_url === "string" ? record.html_url : undefined,
      "github.com",
    );
    if (!htmlUrl) continue;
    const avatarUrl = isTrustedGitHubUrl(
      typeof record.avatar_url === "string" ? record.avatar_url : undefined,
      "avatars.githubusercontent.com",
    );
    const contributions = typeof record.contributions === "number" && Number.isFinite(record.contributions)
      ? Math.max(0, Math.floor(record.contributions))
      : 0;
    seen.add(normalized);
    items.push({ login, avatarUrl, htmlUrl, contributions });
  }
  return items;
}

async function fetchLatestFromGitHub(): Promise<LatestRelease | "not-modified"> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {
      "User-Agent": `${GITHUB_OWNER}-${GITHUB_REPO}-server`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (GITHUB_TOKEN) headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
    if (lastSuccess?.etag) headers["If-None-Match"] = lastSuccess.etag;

    const response = await fetch(GITHUB_API, { signal: controller.signal, headers });
    if (response.status === 304) return "not-modified";
    if (!response.ok) {
      const remaining = response.headers.get("x-ratelimit-remaining");
      const reset = response.headers.get("x-ratelimit-reset");
      const extra = remaining !== null ? ` (rate-limit remaining=${remaining} reset=${reset})` : "";
      throw new Error(`GitHub API ${response.status} ${response.statusText}${extra}`);
    }

    const data = (await response.json()) as {
      tag_name?: string;
      name?: string;
      html_url?: string;
      published_at?: string;
      prerelease?: boolean;
      draft?: boolean;
      body?: string;
      assets?: Array<{
        name?: string;
        size?: number;
        content_type?: string;
        browser_download_url?: string;
      }>;
    };
    const tag = data.tag_name || "";
    const payload: LatestRelease = {
      available: true,
      tag,
      version: tag.replace(/^v/, ""),
      name: data.name || tag,
      htmlUrl: data.html_url || "",
      publishedAt: data.published_at || "",
      prerelease: Boolean(data.prerelease),
      draft: Boolean(data.draft),
      body: data.body || "",
      assets: (data.assets || [])
        .filter((asset) => !!asset.browser_download_url && !!asset.name)
        .map((asset) => ({
          name: asset.name || "",
          size: typeof asset.size === "number" ? asset.size : 0,
          contentType: asset.content_type || "application/octet-stream",
          browserDownloadUrl: asset.browser_download_url || "",
        })),
    };
    lastSuccess = { payload, etag: response.headers.get("etag") };
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * GitHub REST API 触发公共限额时，从官方 Release 页面恢复真实资产列表。
 * expanded_assets 是 Release 页面自身使用的公开片段，不消耗 REST API 配额；
 * 这里只接受当前仓库的 /releases/download/ 链接，绝不根据版本号猜文件名。
 */
async function fetchLatestFromReleasePage(): Promise<LatestRelease> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const headers = {
    "User-Agent": `${GITHUB_OWNER}-${GITHUB_REPO}-server`,
    Accept: "text/html",
  };

  try {
    const releaseResponse = await fetch(GITHUB_LATEST_RELEASE_URL, {
      signal: controller.signal,
      headers,
      redirect: "follow",
    });
    if (!releaseResponse.ok) {
      throw new Error(`GitHub Release page ${releaseResponse.status} ${releaseResponse.statusText}`);
    }

    const releaseUrl = new URL(releaseResponse.url);
    const tagMarker = "/releases/tag/";
    const tagIndex = releaseUrl.pathname.indexOf(tagMarker);
    if (releaseUrl.hostname !== "github.com" || tagIndex < 0) {
      throw new Error("GitHub Release page did not resolve to a release tag");
    }
    const encodedTag = releaseUrl.pathname.slice(tagIndex + tagMarker.length).replace(/\/$/, "");
    const tag = decodeURIComponent(encodedTag);
    if (!tag) throw new Error("GitHub Release page returned an empty tag");

    const assetsResponse = await fetch(
      `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/expanded_assets/${encodeURIComponent(tag)}`,
      { signal: controller.signal, headers },
    );
    if (!assetsResponse.ok) {
      throw new Error(`GitHub assets page ${assetsResponse.status} ${assetsResponse.statusText}`);
    }

    const html = await assetsResponse.text();
    const repoPathPrefix = `/${GITHUB_OWNER}/${GITHUB_REPO}/releases/download/`;
    const seen = new Set<string>();
    const assets: ReleaseAsset[] = [];
    for (const match of html.matchAll(/href="([^"]*\/releases\/download\/[^"]+)"/g)) {
      const href = match[1].replace(/&amp;/g, "&");
      const assetUrl = new URL(href, "https://github.com");
      if (assetUrl.hostname !== "github.com" || !assetUrl.pathname.startsWith(repoPathPrefix)) continue;
      const encodedName = assetUrl.pathname.split("/").pop() || "";
      const name = decodeURIComponent(encodedName);
      if (!name || seen.has(assetUrl.href)) continue;
      seen.add(assetUrl.href);
      assets.push({
        name,
        size: 0,
        contentType: "application/octet-stream",
        browserDownloadUrl: assetUrl.href,
      });
    }
    if (assets.length === 0) throw new Error("GitHub assets page returned no downloadable assets");

    return {
      available: true,
      tag,
      version: tag.replace(/^v/, ""),
      name: tag,
      htmlUrl: releaseUrl.href,
      publishedAt: "",
      prerelease: false,
      draft: false,
      body: "",
      assets,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function refreshLatestRelease(): Promise<LatestReleasePayload> {
  const now = Date.now();
  try {
    const result = await fetchLatestFromGitHub();
    const payload = result === "not-modified" ? lastSuccess!.payload : result;
    current = { at: now, ttl: CACHE_TTL_MS, payload };
    return payload;
  } catch (apiError) {
    try {
      const payload = await fetchLatestFromReleasePage();
      lastSuccess = { payload, etag: null };
      current = { at: now, ttl: CACHE_TTL_MS, payload };
      return payload;
    } catch (pageError) {
      if (lastSuccess) {
        current = { at: now, ttl: FAIL_CACHE_TTL_MS, payload: lastSuccess.payload };
        return lastSuccess.payload;
      }
      const apiReason = apiError instanceof Error ? apiError.message : String(apiError);
      const pageReason = pageError instanceof Error ? pageError.message : String(pageError);
      const payload: ReleaseUnavailable = {
        available: false,
        reason: `${apiReason}; Release page fallback failed: ${pageReason}`,
      };
      current = { at: now, ttl: FAIL_CACHE_TTL_MS, payload };
      return payload;
    }
  }
}

/**
 * 返回缓存后的最新稳定 Release 原始信息。
 * 多个并发调用共享同一个 in-flight Promise，避免缓存过期瞬间形成外呼风暴。
 */
export async function getLatestReleasePayload(): Promise<LatestReleasePayload> {
  const now = Date.now();
  if (current && now - current.at < current.ttl) return current.payload;
  if (!inFlight) {
    inFlight = refreshLatestRelease().finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

async function fetchContributorsFromGitHub(
  fetchImpl: typeof fetch = fetch,
): Promise<ContributorsAvailable | "not-modified"> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {
      "User-Agent": `${GITHUB_OWNER}-${GITHUB_REPO}-server`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (GITHUB_TOKEN) headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
    if (lastContributorsSuccess?.etag) headers["If-None-Match"] = lastContributorsSuccess.etag;

    const response = await fetchImpl(GITHUB_CONTRIBUTORS_API, { signal: controller.signal, headers });
    if (response.status === 304 && lastContributorsSuccess) return "not-modified";
    if (!response.ok) {
      const remaining = response.headers.get("x-ratelimit-remaining");
      const reset = response.headers.get("x-ratelimit-reset");
      const extra = remaining !== null ? ` (rate-limit remaining=${remaining} reset=${reset})` : "";
      throw new Error(`GitHub API ${response.status} ${response.statusText}${extra}`);
    }

    const contributors = parseGitHubContributorsPayload(await response.json());
    if (contributors.length === 0) {
      throw new Error("GitHub contributors API returned no valid human contributors");
    }
    const payload: ContributorsAvailable = { available: true, contributors };
    lastContributorsSuccess = { payload, etag: response.headers.get("etag") };
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

async function refreshContributors(options?: {
  now?: () => number;
  fetchImpl?: typeof fetch;
}): Promise<ContributorsPayload> {
  const now = (options?.now ?? Date.now)();
  try {
    const result = await fetchContributorsFromGitHub(options?.fetchImpl ?? fetch);
    const payload = result === "not-modified" ? lastContributorsSuccess!.payload : result;
    currentContributors = { at: now, ttl: CONTRIBUTORS_CACHE_TTL_MS, payload };
    return payload;
  } catch (error) {
    if (lastContributorsSuccess) {
      currentContributors = { at: now, ttl: FAIL_CACHE_TTL_MS, payload: lastContributorsSuccess.payload };
      return lastContributorsSuccess.payload;
    }
    const reason = error instanceof Error ? error.message : String(error);
    const payload: ContributorsUnavailable = { available: false, reason };
    currentContributors = { at: now, ttl: FAIL_CACHE_TTL_MS, payload };
    return payload;
  }
}

/**
 * 返回缓存后的 GitHub 仓库贡献者列表（已过滤 bot 与非可信链接）。
 * 成功缓存 1 小时，失败缓存 5 分钟；支持 ETag 与 stale-while-error。
 */
export async function getContributorsPayload(options?: {
  now?: () => number;
  fetchImpl?: typeof fetch;
}): Promise<ContributorsPayload> {
  const now = (options?.now ?? Date.now)();
  if (currentContributors && now - currentContributors.at < currentContributors.ttl) {
    return currentContributors.payload;
  }
  if (!inFlightContributors) {
    inFlightContributors = refreshContributors(options).finally(() => {
      inFlightContributors = null;
    });
  }
  return inFlightContributors;
}

export function resetContributorsCacheForTest(): void {
  lastContributorsSuccess = null;
  currentContributors = null;
  inFlightContributors = null;
}

router.get("/latest", async (c) => c.json(await getLatestReleasePayload()));

// Mirror availability is separate from GitHub release discovery, so failures
// never break the installation list or the desktop updater's release cache.
router.get("/latest/mirror", async (c) => {
  const release = await getLatestReleasePayload();
  if (!release.available) return c.json({ available: false, tag: "" });
  return c.json(await fetchVerifiedR2Mirror(release));
});

router.get("/contributors", async (c) => c.json(await getContributorsPayload()));

export default router;
