// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import zhCNMessages from "@/i18n/locales/zh-CN.json";
import zhTWMessages from "@/i18n/locales/zh-TW.json";
import enMessages from "@/i18n/locales/en.json";
import jaMessages from "@/i18n/locales/ja.json";
import koMessages from "@/i18n/locales/ko.json";
import { SETTINGS_TAB_META } from "@/components/settings/shell/settingsNavMeta";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number | string }) => {
      const value = key
        .split(".")
        .reduce<unknown>(
          (acc, seg) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[seg] : undefined),
          zhCNMessages,
        );
      if (typeof value === "string" && opts?.count !== undefined) {
        return value.replace("{{count}}", String(opts.count));
      }
      return typeof value === "string" ? value : key;
    },
  }),
}));

import { api } from "@/lib/api";
import {
  BUILT_IN_CONTRIBUTORS,
  GITHUB_CONTRIBUTORS_URL,
  GITHUB_PULLS_URL,
  getContributorInitials,
  isBotOrIgnoredLogin,
  mergeContributors,
} from "@/lib/contributors";
import AboutContributorsCard from "@/components/settings/AboutContributorsCard";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LOCALE_MESSAGES = {
  "zh-CN": zhCNMessages,
  "zh-TW": zhTWMessages,
  en: enMessages,
  ja: jaMessages,
  ko: koMessages,
} as const;

describe("contributors helper logic", () => {
  it("filters automation bots and web-flow while merging new human contributors", () => {
    expect(isBotOrIgnoredLogin("github-actions[bot]")).toBe(true);
    expect(isBotOrIgnoredLogin("web-flow")).toBe(true);
    expect(isBotOrIgnoredLogin("StarEllis")).toBe(false);

    const merged = mergeContributors(BUILT_IN_CONTRIBUTORS, [
      {
        login: "github-actions[bot]",
        avatarUrl: "https://avatars.githubusercontent.com/in/15368?v=4",
        htmlUrl: "https://github.com/apps/github-actions",
        contributions: 999,
      },
      {
        login: "web-flow",
        avatarUrl: "https://avatars.githubusercontent.com/u/19864447?v=4",
        htmlUrl: "https://github.com/web-flow",
        contributions: 50,
      },
      {
        login: "untrusted-user",
        avatarUrl: "https://evil.example/avatar.png",
        htmlUrl: "https://evil.example/untrusted-user",
        contributions: 88,
      },
      {
        login: "new-builder",
        avatarUrl: "https://avatars.githubusercontent.com/u/123456?v=4",
        htmlUrl: "https://github.com/new-builder",
        contributions: 9,
      },
      {
        login: "StarEllis",
        avatarUrl: "https://avatars.githubusercontent.com/u/20092149?v=4",
        htmlUrl: "https://github.com/StarEllis",
        contributions: 42,
      },
    ]);

    expect(merged[0].login).toBe("cropflre");
    expect(merged[0].role).toBe("creator");
    expect(merged[1].login).toBe("StarEllis");
    expect(merged[1].contributions).toBe(42);
    expect(merged.some((item) => item.login === "new-builder")).toBe(true);
    expect(merged.some((item) => item.login === "github-actions[bot]")).toBe(false);
    expect(merged.some((item) => item.login === "web-flow")).toBe(false);
    expect(merged.some((item) => item.login === "untrusted-user")).toBe(false);
    // Preserves curated display name on baseline contributors
    const blackCarp = merged.find((item) => item.login === "gao1239520176");
    expect(blackCarp?.displayName).toBe("BlackCarp");
  });

  it("computes readable fallback initials", () => {
    expect(getContributorInitials({ login: "vector9584", displayName: "Ruibing Wang" })).toBe("RW");
    expect(getContributorInitials({ login: "cropflre" })).toBe("CR");
  });
});

describe("AboutContributorsCard", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("renders built-in contributors offline with safe GitHub links and avatar fallback", async () => {
    vi.spyOn(api, "getContributors").mockResolvedValue({ available: false, reason: "offline" });

    await act(async () => {
      root.render(<AboutContributorsCard />);
    });

    const text = host.textContent || "";
    const baselineTotalCommits = BUILT_IN_CONTRIBUTORS.reduce((sum, item) => sum + item.contributions, 0);
    expect(text).toContain("开源贡献者");
    expect(text).toContain(`${BUILT_IN_CONTRIBUTORS.length} 位贡献者`);
    expect(text).toContain(`${baselineTotalCommits} 次提交`);
    expect(text).toContain("cropflre");
    expect(text).toContain("6678 次提交");
    expect(text).toContain("作者");
    expect(text).toContain("StarEllis");
    expect(text).toContain("17 次提交");
    expect(text).toContain("jibwf");
    expect(text).toContain("14 次提交");
    expect(text).toContain("BlackCarp");
    expect(text).toContain("4 次提交");
    expect(text).toContain("tomkrus");
    expect(text).toContain("1 次提交");

    const links = Array.from(host.querySelectorAll<HTMLAnchorElement>("a"));
    expect(links.some((a) => a.href === GITHUB_CONTRIBUTORS_URL)).toBe(true);
    expect(links.some((a) => a.href === GITHUB_PULLS_URL)).toBe(true);
    for (const link of links) {
      expect(link.target).toBe("_blank");
      expect(link.rel).toContain("noopener");
      expect(link.rel).toContain("noreferrer");
      expect(link.href.startsWith("https://github.com/")).toBe(true);
    }

    // Trigger image error on first avatar and verify initials monogram fallback replaces img
    const firstImg = host.querySelector<HTMLImageElement>("img")!;
    expect(firstImg).toBeTruthy();
    await act(async () => {
      firstImg.dispatchEvent(new Event("error"));
    });
    expect(host.querySelectorAll("img").length).toBe(BUILT_IN_CONTRIBUTORS.length - 1);
    expect(host.textContent).toContain("CR");
  });

  it("merges newly discovered contributors from the backend proxy", async () => {
    vi.spyOn(api, "getContributors").mockResolvedValue({
      available: true,
      contributors: [
        {
          login: "fresh-contributor",
          avatarUrl: "https://avatars.githubusercontent.com/u/999999?v=4",
          htmlUrl: "https://github.com/fresh-contributor",
          contributions: 3,
        },
      ],
    });

    await act(async () => {
      root.render(<AboutContributorsCard />);
    });

    await vi.waitFor(() => {
      expect(host.textContent).toContain("fresh-contributor");
      expect(host.textContent).toContain("3 次提交");
      expect(host.textContent).toContain(`${BUILT_IN_CONTRIBUTORS.length + 1} 位贡献者`);
      const nextTotal = BUILT_IN_CONTRIBUTORS.reduce((sum, item) => sum + item.contributions, 0) + 3;
      expect(host.textContent).toContain(`${nextTotal} 次提交`);
    });
  });

  it.each(["zh-CN", "zh-TW", "en", "ja", "ko"] as const)(
    "provides all localized contributor labels in %s",
    (locale) => {
      const messages = LOCALE_MESSAGES[locale];
      const keys = [
        "contributorsTitle",
        "contributorsSubtitle",
        "contributorsCount",
        "contributorsViewAll",
        "contributorRoleCreator",
        "contributorCommitsOne",
        "contributorCommits",
        "contributorsJoinHint",
        "contributorsJoinAction",
      ] as const;
      for (const key of keys) {
        expect(messages.about[key]).toMatch(/\S/);
      }
      expect(messages.about.contributorsCount).toContain("{{count}}");
      expect(messages.about.contributorCommitsOne).toContain("{{count}}");
      expect(messages.about.contributorCommits).toContain("{{count}}");
    },
  );

  it("exposes contributor keywords in About tab search metadata", () => {
    expect(SETTINGS_TAB_META.about.keywords).toContain("贡献者");
    expect(SETTINGS_TAB_META.about.keywords).toContain("contributors");
  });
});
