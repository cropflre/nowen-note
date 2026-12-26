import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function source(relativeUrl: string) {
  return readFileSync(new URL(relativeUrl, import.meta.url), "utf8");
}

describe("about Nowen 开源实验室公众号入口", () => {
  it("展示二维码及双语文案", () => {
    const settings = source("../../components/SettingsModal.tsx");
    const zh = source("../../i18n/locales/zh-CN.json");
    const en = source("../../i18n/locales/en.json");

    expect(settings).toContain('import communityQr from "@/assets/community/nowen-lab-wechat.jpg"');
    expect(settings).toContain("src={communityQr}");
    expect(settings).toContain("about.communityQrTitle");
    expect(settings).toContain("about.communityQrDesc");
    expect(zh).toContain('"communityQrTitle": "Nowen 开源实验室"');
    expect(en).toContain('"communityQrTitle": "Nowen Open Source Lab"');
  });

  it("按品牌、更新、社区、功能、生态、支持、合作和页脚排列", () => {
    const settings = source("../../components/SettingsModal.tsx");
    const sections = [
      "<DouyinCommunityEntry",
      "<VersionCompareCard />",
      "<HotUpdateStatusCard />",
      "onClick={() => setShowWhatsNew(true)}",
      "t('about.communitySectionTitle')",
      "href={feedbackMailto}",
      "t('about.features')",
      't("ecosystem.aboutPromoTitle")',
      "t('about.sponsor')",
      "t('about.businessPartnerships')",
      "t('about.license')",
      "<SourceLink />",
      "onClick={() => setShowAuthorStory(true)}",
      "t('about.authorStory')",
      "t('about.madeWith')",
    ];
    let previous = -1;
    for (const marker of sections) {
      const position = settings.indexOf(marker);
      expect(position, marker).toBeGreaterThan(previous);
      expect(settings.split(marker)).toHaveLength(2);
      previous = position;
    }
  });

  it("关于页不再展示贡献者统计卡，保留原独立组件与署名记录", () => {
    const settings = source("../../components/SettingsModal.tsx");
    expect(settings).not.toContain("AboutContributorsCard");
  });

  it("作者感言入口只显示标题，点击后仍可阅读", () => {
    const settings = source("../../components/SettingsModal.tsx");
    expect(settings).not.toContain("about.authorStoryDesc");
    expect(settings).not.toContain("about.authorStoryAction");
    expect(settings).toContain("open={showAuthorStory}");
  });

  it("随前端构建携带公众号二维码", () => {
    const image = readFileSync(
      path.join(process.cwd(), "src", "assets", "community", "nowen-lab-wechat.jpg"),
    );
    expect(image.byteLength).toBeGreaterThan(0);
  });
});
