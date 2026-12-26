import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = (relativeUrl: string) =>
  readFileSync(new URL(relativeUrl, import.meta.url), "utf8");

describe("about branded platform icons", () => {
  it.each([
    ["https://nowen.cn/", "defaultAppIcon"],
    ["https://space.bilibili.com/12468200?spm_id_from=333.33.0.0", "bilibiliBrand"],
    ["https://zhiyou.smzdm.com/member/1840617884", "smzdmBrand"],
    ["https://www.zhihu.com/people/NowenLabs", "zhihuBrand"],
    ["https://www.xiaohongshu.com/user/profile/5b6d5a9df7e8b974674147fb", "xiaohongshuBrand"],
  ])("shows a local brand asset for %s", (url, asset) => {
    const settings = source("../SettingsModal.tsx");
    const link = (settings.match(/<a\s[\s\S]*?<\/a>/g) ?? [])
      .find((candidate) => candidate.includes(`href="${url}"`) && candidate.includes(`src={${asset}}`));
    expect(link).toBeDefined();
    expect(link).toContain('alt=""');
    expect(link).toContain("object-contain");
  });

  it.each(["bilibili", "smzdm", "zhihu", "xiaohongshu", "douyin", "microsoft", "huawei"])(
    "ships a valid local PNG for %s",
    (name) => {
      const bytes = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../assets/community/brand-icons", `${name}.png`));
      expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(bytes.readUInt32BE(16)).toBeGreaterThanOrEqual(16);
      expect(bytes.readUInt32BE(20)).toBeGreaterThanOrEqual(16);
    },
  );

  it("keeps store links and brand icons in Downloads, not About", () => {
    const settings = source("../SettingsModal.tsx");
    const download = source("../DownloadPanel.tsx");
    const component = source("../settings/AppGalleryDownloadLink.tsx");
    expect(settings).not.toContain("https://apps.microsoft.com/detail/9MZ7Z6S39LL3");
    expect(settings).not.toContain("<AppGalleryDownloadLink");
    expect(download).toContain('https://apps.microsoft.com/detail/9MZ7Z6S39LL3');
    expect(download).toContain("href={MICROSOFT_STORE_URL}");
    expect(download).toContain("src={microsoftStoreBrand}");
    expect(download).toContain("src={appGalleryBrand}");
    expect(download.match(/<AppGalleryDownloadLink\b/g)).toHaveLength(1);
    expect(component).toContain("https://appgallery.huawei.com/app/detail?id=com.nowen.note");
  });
});
