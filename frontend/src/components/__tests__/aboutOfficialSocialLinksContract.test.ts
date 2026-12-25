import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = (relativeUrl: string) =>
  readFileSync(new URL(relativeUrl, import.meta.url), "utf8");

const profiles = [
  ["https://space.bilibili.com/12468200?spm_id_from=333.33.0.0", "officialBilibili"],
  ["https://zhiyou.smzdm.com/member/1840617884", "officialSmzdm"],
  ["https://www.zhihu.com/people/NowenLabs", "officialZhihu"],
  ["https://www.xiaohongshu.com/user/profile/5b6d5a9df7e8b974674147fb", "officialXiaohongshu"],
] as const;

describe("about official social profiles", () => {
  it.each(profiles)("links to %s in a separate safe window", (url, key) => {
    const settings = source("../SettingsModal.tsx");
    const links = settings.match(/<a\s[\s\S]*?<\/a>/g) ?? [];
    const link = links.find((candidate) => candidate.includes(`href="${url}"`));
    expect(link).toBeDefined();
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(link).toContain(`t('about.${key}')`);
  });

  it.each(["zh-CN", "zh-TW", "en", "ja", "ko"])(
    "provides all labels in the %s module and aggregate",
    (locale) => {
      const messages = JSON.parse(source(`../../i18n/locales/${locale}.json`));
      const settings = JSON.parse(source(`../../i18n/locales/${locale}/settings.json`));
      for (const [, key] of profiles) {
        expect(settings.about[key]).toMatch(/\S/);
        expect(messages.about[key]).toBe(settings.about[key]);
      }
    },
  );
});
