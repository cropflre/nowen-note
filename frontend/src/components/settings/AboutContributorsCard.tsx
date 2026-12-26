import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Crown, GitCommitHorizontal, GitPullRequest, HeartHandshake } from "lucide-react";
import { api } from "@/lib/api";
import {
  BUILT_IN_CONTRIBUTORS,
  GITHUB_CONTRIBUTORS_URL,
  GITHUB_PULLS_URL,
  getContributorAvatarGradient,
  getContributorInitials,
  mergeContributors,
  type AboutContributor,
} from "@/lib/contributors";
import { cn } from "@/lib/utils";
import { SettingsBentoCard } from "./shell/SettingsVisualKit";

/**
 * 「关于」页的开源贡献者致谢卡。
 *
 * - 首屏直接展示内置基线，离线、内网 NAS 或移动端纯本地模式也能完整呈现且零闪烁；
 * - 联网时静默拉取 /api/releases/contributors 合并最新的 GitHub 贡献者列表与提交计数；
 * - 头像加载失败时（如 GitHub 头像受限）自动降级为稳定的渐变首字母徽章，避免裂图。
 */
export default function AboutContributorsCard() {
  const { t } = useTranslation();
  const [contributors, setContributors] = useState<AboutContributor[]>(() =>
    mergeContributors(BUILT_IN_CONTRIBUTORS, []),
  );
  const [failedAvatars, setFailedAvatars] = useState<Record<string, true>>({});

  useEffect(() => {
    let cancelled = false;
    void api.getContributors().then((res) => {
      if (cancelled || !res.available || res.contributors.length === 0) return;
      setContributors(mergeContributors(BUILT_IN_CONTRIBUTORS, res.contributors));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const markAvatarFailed = (login: string) => {
    setFailedAvatars((prev) => (prev[login] ? prev : { ...prev, [login]: true }));
  };

  const formatCommitCount = (count: number) => {
    return count === 1
      ? t("about.contributorCommitsOne", { count })
      : t("about.contributorCommits", { count });
  };

  const totalCommits = contributors.reduce((sum, item) => sum + Math.max(0, item.contributions), 0);

  return (
    <SettingsBentoCard
      className="bg-gradient-to-br from-violet-500/[0.06] via-white/95 to-sky-500/[0.05] p-4 space-y-3.5 dark:from-violet-500/[0.11] dark:via-zinc-900/75 dark:to-sky-500/[0.07]"
    >
      {/* 头部：标题 + 人数/总提交胶囊 + GitHub 贡献者总览链接 */}
      <div className="relative z-10 flex flex-wrap items-start justify-between gap-2.5">
        <div className="flex min-w-0 items-start gap-2.5">
          <span
            aria-hidden
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500/20 to-sky-500/20 text-violet-700 ring-1 ring-inset ring-violet-500/20 dark:text-violet-300"
          >
            <HeartHandshake size={16} />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {t("about.contributorsTitle")}
              </h3>
              <span className="inline-flex items-center rounded-full bg-violet-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-violet-700 ring-1 ring-inset ring-violet-500/20 dark:text-violet-300">
                {t("about.contributorsCount", { count: contributors.length })}
              </span>
              {totalCommits > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-sky-700 ring-1 ring-inset ring-sky-500/20 dark:text-sky-300">
                  <GitCommitHorizontal size={11} aria-hidden className="shrink-0" />
                  <span>{formatCommitCount(totalCommits)}</span>
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
              {t("about.contributorsSubtitle")}
            </p>
          </div>
        </div>

        <a
          href={GITHUB_CONTRIBUTORS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="nowen-tactile-btn group/all inline-flex shrink-0 items-center gap-1 rounded-xl border border-zinc-200/80 bg-white/85 px-2.5 py-1.5 text-[11px] font-medium text-zinc-600 hover:border-violet-400/50 hover:text-violet-700 dark:border-zinc-700/80 dark:bg-zinc-900/75 dark:text-zinc-300 dark:hover:text-violet-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
        >
          <span>{t("about.contributorsViewAll")}</span>
          <ArrowUpRight
            size={12}
            className="opacity-70 transition-transform duration-150 motion-safe:group-hover/all:translate-x-0.5 motion-safe:group-hover/all:-translate-y-0.5"
            aria-hidden
          />
        </a>
      </div>

      {/* 贡献者 Bento 网格 */}
      <div
        role="list"
        aria-label={t("about.contributorsTitle")}
        className="relative z-10 grid grid-cols-1 min-[420px]:grid-cols-2 sm:grid-cols-3 gap-2"
      >
        {contributors.map((contributor) => {
          const isCreator = contributor.role === "creator";
          const primaryLabel = contributor.displayName || contributor.login;
          const avatarBroken = !contributor.avatarUrl || Boolean(failedAvatars[contributor.login]);
          const commitLabel = contributor.contributions > 0 ? formatCommitCount(contributor.contributions) : "";
          const accessibleLabel = commitLabel
            ? `${primaryLabel} (@${contributor.login}) · ${commitLabel}`
            : `${primaryLabel} (@${contributor.login})`;

          return (
            <a
              key={contributor.login}
              role="listitem"
              href={contributor.htmlUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={accessibleLabel}
              aria-label={accessibleLabel}
              className={cn(
                "group/person flex items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-all duration-200 motion-safe:hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
                isCreator
                  ? "border-amber-500/30 bg-gradient-to-br from-amber-500/[0.08] via-white/95 to-orange-500/[0.04] hover:border-amber-400/60 hover:shadow-xs dark:border-amber-400/25 dark:from-amber-500/[0.12] dark:via-zinc-900/80 dark:to-orange-500/[0.06]"
                  : "border-zinc-200/75 bg-white/80 hover:border-violet-400/45 hover:bg-white hover:shadow-xs dark:border-zinc-800/80 dark:bg-zinc-900/65 dark:hover:border-violet-400/35 dark:hover:bg-zinc-900/90",
              )}
            >
              {/* 头像 / 离线首字母降级 */}
              <span
                className={cn(
                  "relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full ring-1 ring-inset transition-transform duration-200 motion-safe:group-hover/person:scale-105",
                  isCreator
                    ? "ring-amber-500/35"
                    : "ring-zinc-900/10 dark:ring-white/10",
                )}
              >
                {avatarBroken ? (
                  <span
                    aria-hidden
                    className={cn(
                      "flex h-full w-full items-center justify-center bg-gradient-to-br font-mono text-[11px] font-bold text-white select-none",
                      getContributorAvatarGradient(contributor.login),
                    )}
                  >
                    {getContributorInitials(contributor)}
                  </span>
                ) : (
                  <img
                    src={contributor.avatarUrl}
                    alt={primaryLabel}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    draggable={false}
                    onError={() => markAvatarFailed(contributor.login)}
                    className="h-full w-full object-cover"
                  />
                )}
              </span>

              {/* 昵称 + 角色徽标 + @handle + 提交次数 */}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1">
                  <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    {primaryLabel}
                  </span>
                  {isCreator && (
                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-semibold leading-none text-amber-700 ring-1 ring-inset ring-amber-500/25 dark:text-amber-300">
                      <Crown size={9} aria-hidden />
                      {t("about.contributorRoleCreator")}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 truncate font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                  @{contributor.login}
                </div>
                {commitLabel && (
                  <div
                    className={cn(
                      "mt-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none tabular-nums",
                      isCreator
                        ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                        : "bg-zinc-900/[0.045] text-zinc-600 dark:bg-white/[0.06] dark:text-zinc-300",
                    )}
                  >
                    <GitCommitHorizontal size={10} aria-hidden className="shrink-0 opacity-75" />
                    <span>{commitLabel}</span>
                  </div>
                )}
              </div>

              <ArrowUpRight
                size={12}
                aria-hidden
                className="shrink-0 text-zinc-400 opacity-60 transition-all duration-150 group-hover/person:opacity-100 group-hover/person:text-violet-600 motion-safe:group-hover/person:translate-x-0.5 motion-safe:group-hover/person:-translate-y-0.5 dark:group-hover/person:text-violet-300"
              />
            </a>
          );
        })}
      </div>

      {/* 底部共建邀请条 */}
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200/60 pt-2.5 text-[11px] text-zinc-500 dark:border-zinc-800/70 dark:text-zinc-400">
        <span className="inline-flex items-center gap-1.5 min-w-0">
          <GitPullRequest size={12} className="shrink-0 text-violet-600 dark:text-violet-400" aria-hidden />
          <span className="leading-relaxed">{t("about.contributorsJoinHint")}</span>
        </span>
        <a
          href={GITHUB_PULLS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex shrink-0 items-center gap-0.5 font-medium text-violet-700 hover:underline dark:text-violet-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary rounded"
        >
          <span>{t("about.contributorsJoinAction")}</span>
          <ArrowUpRight size={11} aria-hidden />
        </a>
      </div>
    </SettingsBentoCard>
  );
}
