export type ContributorRole = "creator" | "contributor";

export interface AboutContributor {
  login: string;
  displayName?: string;
  avatarUrl: string;
  htmlUrl: string;
  role: ContributorRole;
  contributions: number;
}

export interface RemoteContributor {
  login: string;
  avatarUrl: string;
  htmlUrl: string;
  contributions: number;
}

export const GITHUB_CONTRIBUTORS_URL = "https://github.com/cropflre/nowen-note/graphs/contributors";
export const GITHUB_PULLS_URL = "https://github.com/cropflre/nowen-note/pulls";

const IGNORED_LOGINS = new Set(["web-flow"]);

/**
 * 内置仓库贡献者基线（按 GitHub 贡献记录与合并 PR 整理，已过滤自动化机器人与维护者历史别名）。
 *
 * 离线、移动端本地模式、内网 NAS 或 GitHub 不可达时直接展示本基线；
 * 在线环境会通过后端 /api/releases/contributors 合并最新的 GitHub 贡献者列表，
 * 让后续新加入的贡献者也能自动出现在「关于」页中。
 */
export const BUILT_IN_CONTRIBUTORS: ReadonlyArray<AboutContributor> = [
  {
    login: "cropflre",
    avatarUrl: "https://avatars.githubusercontent.com/u/21305704?v=4",
    htmlUrl: "https://github.com/cropflre",
    role: "creator",
    contributions: 6678,
  },
  {
    login: "StarEllis",
    avatarUrl: "https://avatars.githubusercontent.com/u/20092149?v=4",
    htmlUrl: "https://github.com/StarEllis",
    role: "contributor",
    contributions: 17,
  },
  {
    login: "jibwf",
    avatarUrl: "https://avatars.githubusercontent.com/u/65640470?v=4",
    htmlUrl: "https://github.com/jibwf",
    role: "contributor",
    contributions: 14,
  },
  {
    login: "liamlycoder",
    displayName: "Liamcoder",
    avatarUrl: "https://avatars.githubusercontent.com/u/38812697?v=4",
    htmlUrl: "https://github.com/liamlycoder",
    role: "contributor",
    contributions: 5,
  },
  {
    login: "gao1239520176",
    displayName: "BlackCarp",
    avatarUrl: "https://avatars.githubusercontent.com/u/75358461?v=4",
    htmlUrl: "https://github.com/gao1239520176",
    role: "contributor",
    contributions: 4,
  },
  {
    login: "jsongmax",
    displayName: "Json Mar",
    avatarUrl: "https://avatars.githubusercontent.com/u/54309806?v=4",
    htmlUrl: "https://github.com/jsongmax",
    role: "contributor",
    contributions: 2,
  },
  {
    login: "tomkrus007",
    displayName: "tomkrus",
    avatarUrl: "https://avatars.githubusercontent.com/u/941421?v=4",
    htmlUrl: "https://github.com/tomkrus007",
    role: "contributor",
    contributions: 1,
  },
  {
    login: "keiluo",
    avatarUrl: "https://avatars.githubusercontent.com/u/25787791?v=4",
    htmlUrl: "https://github.com/keiluo",
    role: "contributor",
    contributions: 1,
  },
  {
    login: "vector9584",
    displayName: "Ruibing Wang",
    avatarUrl: "https://avatars.githubusercontent.com/u/60135166?v=4",
    htmlUrl: "https://github.com/vector9584",
    role: "contributor",
    contributions: 1,
  },
];

export function isBotOrIgnoredLogin(login: string): boolean {
  const normalized = login.trim().toLowerCase();
  if (!normalized) return true;
  return normalized.endsWith("[bot]") || IGNORED_LOGINS.has(normalized);
}

function sanitizeTrustedUrl(raw: string, expectedHost: string): string {
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" || parsed.hostname !== expectedHost) return "";
    return parsed.href;
  } catch {
    return "";
  }
}

export function mergeContributors(
  baseline: ReadonlyArray<AboutContributor>,
  remote: ReadonlyArray<RemoteContributor>,
): AboutContributor[] {
  const map = new Map<string, AboutContributor>();
  for (const item of baseline) {
    const key = item.login.trim().toLowerCase();
    if (!key || isBotOrIgnoredLogin(key)) continue;
    map.set(key, { ...item });
  }

  for (const item of remote) {
    const login = typeof item.login === "string" ? item.login.trim() : "";
    if (!login || isBotOrIgnoredLogin(login)) continue;
    const htmlUrl = sanitizeTrustedUrl(item.htmlUrl, "github.com");
    if (!htmlUrl) continue;
    const avatarUrl = sanitizeTrustedUrl(item.avatarUrl, "avatars.githubusercontent.com");
    const contributions = typeof item.contributions === "number" && Number.isFinite(item.contributions)
      ? Math.max(0, Math.floor(item.contributions))
      : 0;
    const key = login.toLowerCase();
    const existing = map.get(key);
    if (existing) {
      map.set(key, {
        ...existing,
        avatarUrl: avatarUrl || existing.avatarUrl,
        htmlUrl: htmlUrl || existing.htmlUrl,
        contributions: Math.max(existing.contributions, contributions),
      });
    } else {
      map.set(key, {
        login,
        avatarUrl,
        htmlUrl,
        role: "contributor",
        contributions,
      });
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.role !== b.role) return a.role === "creator" ? -1 : 1;
    if (b.contributions !== a.contributions) return b.contributions - a.contributions;
    return a.login.localeCompare(b.login, "en", { sensitivity: "base" });
  });
}

const AVATAR_GRADIENTS = [
  "from-sky-500 to-indigo-500",
  "from-violet-500 to-fuchsia-500",
  "from-emerald-500 to-teal-500",
  "from-amber-500 to-orange-500",
  "from-rose-500 to-pink-500",
  "from-cyan-500 to-blue-500",
] as const;

export function getContributorAvatarGradient(login: string): string {
  let hash = 0;
  for (let i = 0; i < login.length; i += 1) {
    hash = (hash * 31 + login.charCodeAt(i)) >>> 0;
  }
  return AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length];
}

export function getContributorInitials(contributor: Pick<AboutContributor, "login" | "displayName">): string {
  const label = (contributor.displayName || contributor.login).trim();
  if (!label) return "?";
  const parts = label.split(/[\s_-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return label.slice(0, 2).toUpperCase();
}
