import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = (relativeUrl: string) => readFileSync(new URL(relativeUrl, import.meta.url), "utf8");

describe("about official X account", () => {
  it("links directly to the official NOWEN account in a separate safe window", () => {
    const settings = source("../SettingsModal.tsx");
    const link = settings.match(/<a\s+href="https:\/\/x\.com\/NowenLabs"[\s\S]*?<\/a>/)?.[0];
    expect(link).toBeDefined();
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(link).toContain("t('about.officialX')");
    expect(link).toContain("@NowenLabs");
  });

  it.each(["zh-CN", "zh-TW", "en", "ja", "ko"])("provides the localized label in %s", (locale) => {
    const messages = JSON.parse(source(`../../i18n/locales/${locale}.json`));
    expect(messages.about.officialX).toMatch(/\S/);
  });
});
